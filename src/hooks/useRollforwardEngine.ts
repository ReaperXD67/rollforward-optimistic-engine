import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ChaosProfile, Release, ReleaseCommand } from '../../shared/contracts';
import { getSnapshot, ApiProblemError, resetScenario, sendCommand, setChaos } from '../api/client';
import {
  engineReducer,
  initialEngineState,
  nextSendableMutations,
  projectReleases,
} from '../domain/engine';
import { stages } from '../../shared/stages';
import { clearOutbox, readOutbox, writeOutbox } from '../storage/outbox';

export type CreateCommand = <T extends ReleaseCommand['type']>(
  release: Release,
  type: T,
  payload: Extract<ReleaseCommand, { type: T }>['payload'],
) => ReleaseCommand;

const defaultChaos: ChaosProfile = {
  seed: 43110,
  minLatencyMs: 180,
  maxLatencyMs: 620,
  failureRate: 0,
  conflictRate: 0,
};

export function useRollforwardEngine() {
  const [state, dispatch] = useReducer(engineReducer, initialEngineState);
  const [chaos, setChaosState] = useState(defaultChaos);
  const [chaosPending, setChaosPending] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const inFlight = useRef(new Set<string>());
  const retryTimers = useRef(new Map<string, number>());
  const scenarioSequence = useRef(0);
  // Goes up with every reset. An answer to a request from before the reset is ignored.
  const runEpoch = useRef(0);
  // Goes up with every profile pick. A snapshot requested before a pick does not bring the older profile back.
  const profilePicks = useRef(0);
  const channel = useRef<BroadcastChannel | undefined>(undefined);

  useEffect(() => {
    let active = true;
    const epoch = runEpoch.current;
    const picks = profilePicks.current;
    Promise.all([getSnapshot(), readOutbox()])
      .then(([snapshot, persistedMutations]) => {
        if (!active || epoch !== runEpoch.current) return;
        const picked = picks !== profilePicks.current;
        if (!picked) setChaosState(snapshot.chaos);
        dispatch({ type: 'hydrate', snapshot });
        if (persistedMutations.length) {
          if (!picked) {
            scenarioSequence.current = Math.max(
              ...persistedMutations.map((mutation) => mutation.command.scenarioSequence),
            );
          }
          dispatch({ type: 'restore', mutations: persistedMutations });
        }
      })
      .catch((error: unknown) => {
        if (!active || epoch !== runEpoch.current) return;
        setLoadError(error instanceof Error ? error.message : 'Unable to load the release snapshot.');
      });
    return () => {
      active = false;
    };
  }, []);

  const retryLoad = useCallback(async () => {
    const epoch = runEpoch.current;
    const picks = profilePicks.current;
    setLoadError(undefined);
    try {
      const [snapshot, persistedMutations] = await Promise.all([getSnapshot(), readOutbox()]);
      if (epoch !== runEpoch.current) return;
      const picked = picks !== profilePicks.current;
      if (!picked) setChaosState(snapshot.chaos);
      dispatch({ type: 'hydrate', snapshot });
      if (persistedMutations.length) {
        if (!picked) {
          scenarioSequence.current = Math.max(
            ...persistedMutations.map((mutation) => mutation.command.scenarioSequence),
          );
        }
        dispatch({ type: 'restore', mutations: persistedMutations });
      }
    } catch (error: unknown) {
      if (epoch !== runEpoch.current) return;
      setLoadError(error instanceof Error ? error.message : 'Unable to load the release snapshot.');
    }
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const broadcast = new BroadcastChannel('rollforward-canonical-v1');
    channel.current = broadcast;
    broadcast.onmessage = (message) => {
      const candidate = message.data as { type?: string; release?: Release };
      if (candidate.type === 'canonical' && candidate.release) {
        dispatch({ type: 'merge_remote', release: candidate.release });
      }
    };
    return () => {
      broadcast.close();
      channel.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!state.hydrated) return;
    void writeOutbox(state.mutations).catch((error: unknown) => {
      setLoadError(error instanceof Error ? error.message : 'Unable to persist the local outbox.');
    });
  }, [state.hydrated, state.mutations]);

  useEffect(() => {
    const timers = retryTimers.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, []);

  const sendable = nextSendableMutations(state);
  useEffect(() => {
    // Commands stay queued until the server has confirmed a picked profile, so all of them run under it.
    if (chaosPending) return;
    for (const mutation of sendable) {
      if (inFlight.current.has(mutation.command.id)) continue;
      const latest = state.confirmed[mutation.command.releaseId];
      if (!latest) continue;
      const mutationId = mutation.command.id;
      const epoch = runEpoch.current;
      inFlight.current.add(mutationId);
      dispatch({ type: 'send', mutationId, expectedVersion: latest.version });

      void sendCommand(mutation.command, latest.version, mutation.attempts + 1)
        .then(({ release, replayed }) => {
          if (epoch !== runEpoch.current) return;
          dispatch({ type: 'acknowledge', mutationId, release, replayed });
          channel.current?.postMessage({ type: 'canonical', release });
        })
        .catch((error: unknown) => {
          if (epoch !== runEpoch.current) return;
          if (error instanceof ApiProblemError && error.status === 412 && error.problem.latest) {
            dispatch({
              type: 'conflict',
              mutationId,
              problem: error.problem,
              latest: error.problem.latest,
            });
            return;
          }

          const problem =
            error instanceof ApiProblemError
              ? error.problem
              : { code: 'transient_failure' as const, message: 'The network request was interrupted.', retryable: true };
          if (problem.retryable && mutation.attempts < 2) {
            dispatch({ type: 'retry_wait', mutationId, problem });
            const delay = 600 * 2 ** mutation.attempts;
            retryTimers.current.set(
              mutationId,
              window.setTimeout(() => {
                retryTimers.current.delete(mutationId);
                dispatch({ type: 'retry', mutationId });
              }, delay),
            );
          } else {
            dispatch({ type: 'reject', mutationId, problem });
          }
        })
        .finally(() => {
          inFlight.current.delete(mutationId);
        });
    }
  }, [chaosPending, sendable, state.confirmed]);

  const releases = useMemo(() => projectReleases(state), [state]);

  const enqueue = useCallback((command: ReleaseCommand) => {
    dispatch({ type: 'enqueue', command });
  }, []);

  const createCommand = useCallback<CreateCommand>(
    (release, type, payload) => {
      scenarioSequence.current += 1;
      return ({
        id: crypto.randomUUID(),
        releaseId: release.id,
        type,
        payload,
        actor: 'Aman Kumar',
        createdAt: new Date().toISOString(),
        scenarioSequence: scenarioSequence.current,
      }) as ReleaseCommand;
    },
    [],
  );

  const updateChaos = useCallback(async (profile: ChaosProfile) => {
    const epoch = runEpoch.current;
    profilePicks.current += 1;
    setLoadError(undefined);
    scenarioSequence.current = 0;
    setChaosPending(true);
    try {
      const saved = await setChaos(profile);
      if (epoch !== runEpoch.current) return;
      setChaosState(saved);
      setChaosPending(false);
    } catch (error: unknown) {
      if (epoch !== runEpoch.current) return;
      setLoadError(error instanceof Error ? error.message : 'Unable to update the network profile.');
      setChaosPending(false);
    }
  }, []);

  const reset = useCallback(async () => {
    setLoadError(undefined);
    runEpoch.current += 1;
    const epoch = runEpoch.current;
    const picks = profilePicks.current;
    for (const timer of retryTimers.current.values()) window.clearTimeout(timer);
    retryTimers.current.clear();
    inFlight.current.clear();
    try {
      await clearOutbox();
      const snapshot = await resetScenario();
      // A profile picked while the reset was on its way reached the server after it, so that profile stays.
      if (picks === profilePicks.current) {
        scenarioSequence.current = 0;
        setChaosState(snapshot.chaos);
      }
      dispatch({ type: 'reset', snapshot });
    } catch (error: unknown) {
      // A later Reset or guided run has taken over, and only its outcome counts.
      if (epoch !== runEpoch.current) return;
      setLoadError(error instanceof Error ? error.message : 'Unable to reset the scenario.');
      // Answers to commands sent before the click no longer count, so the ones still open are sent again.
      // Their idempotency keys make that safe: the server replays a finished command instead of running it twice.
      dispatch({ type: 'resend_unsettled' });
    } finally {
      // The reset replaces a profile change that was still on its way at the click, so nothing waits for that any more.
      // A profile picked after the click is still awaited.
      if (picks === profilePicks.current) setChaosPending(false);
    }
  }, []);

  const runGuidedScenario = useCallback(async (profile: ChaosProfile) => {
    setLoadError(undefined);
    runEpoch.current += 1;
    const epoch = runEpoch.current;
    const picks = profilePicks.current;
    for (const timer of retryTimers.current.values()) window.clearTimeout(timer);
    retryTimers.current.clear();
    inFlight.current.clear();

    try {
      // A Reset clicked while the run is starting replaces it, so the run stops at its next answer.
      await clearOutbox();
      if (epoch !== runEpoch.current) return;
      const snapshot = await resetScenario();
      if (epoch !== runEpoch.current) return;
      // A profile picked while the run is starting is the newer choice, so the run keeps its reset and stops there.
      if (picks !== profilePicks.current) {
        dispatch({ type: 'reset', snapshot });
        return;
      }
      const savedProfile = await setChaos(profile);
      if (epoch !== runEpoch.current) return;
      if (picks !== profilePicks.current) {
        dispatch({ type: 'reset', snapshot });
        return;
      }
      scenarioSequence.current = 1;
      setChaosState(savedProfile);
      dispatch({ type: 'reset', snapshot: { ...snapshot, chaos: savedProfile } });

      const release = snapshot.releases[0];
      if (!release) return;
      const stageIndex = stages.indexOf(release.stage);
      const nextStage = stages[Math.min(stageIndex + 1, stages.length - 1)];
      if (nextStage === release.stage) return;

      const command: ReleaseCommand = {
        id: crypto.randomUUID(),
        releaseId: release.id,
        type: 'move_stage',
        payload: { stage: nextStage },
        actor: 'Aman Kumar',
        createdAt: new Date().toISOString(),
        scenarioSequence: 1,
      };
      dispatch({ type: 'enqueue', command });
    } catch (error: unknown) {
      if (epoch !== runEpoch.current) return;
      setLoadError(error instanceof Error ? error.message : 'Unable to start the guided failure scenario.');
    } finally {
      if (epoch === runEpoch.current && picks === profilePicks.current) setChaosPending(false);
    }
  }, []);

  return {
    state,
    releases,
    chaos,
    loadError,
    enqueue,
    createCommand,
    updateChaos,
    reset,
    runGuidedScenario,
    retryLoad,
    setOnline: (online: boolean) => dispatch({ type: 'set_online', online }),
    clearSettled: () => dispatch({ type: 'clear_settled' }),
  };
}
