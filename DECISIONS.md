# Engineering decisions

This file is intentionally written for a technical reviewer. It records the decisions that change behavior, the alternatives considered, and the evidence needed to challenge them.

## D-001 — Build a full-stack project, not a frontend-only one

**Status:** Accepted

**Decision:** Cover the interface, the API, and the state between them in one project.

My strongest verifiable work spans both interface and systems concerns: TypeScript/React/Next.js products, Python/FastAPI services, Java APIs, PostgreSQL, Redis, authentication, event-driven integrations, and production runbooks. A project about end-to-end behavior, optimistic state, APIs, and correctness has the greatest overlap with that work.

A frontend-only project would have narrowed the evidence to browser fundamentals.

## D-002 — Optimize for inspectable correctness, not feature volume

**Status:** Accepted

**Decision:** Build one production-shaped optimistic workflow and make its failure semantics observable.

The product will treat an optimistic mutation as a small state machine:

```text
draft -> queued -> in_flight -> acknowledged
                    |              |
                    v              v
                 rejected       superseded
                    |
                    v
               rolled_back
```

The reviewer should be able to answer four questions without reading every file:

- What did the user intend?
- What did the interface render immediately?
- What did the server accept?
- How did the system recover when those facts diverged?

## D-003 — Use explicit preconditions at the API boundary

**Status:** Accepted

**Decision:** Every state-changing request carries an idempotency key and the resource version it was based on.

The server returns a new version with each accepted mutation. A stale precondition becomes a typed conflict rather than a silent last-write-wins overwrite. The client can then rebase a commutative operation or ask for resolution when intent is ambiguous.

This mirrors HTTP's `If-Match` semantics for preventing lost updates while keeping the demo implementation small and inspectable.

## D-004 — Separate the domain reducer from transport and animation

**Status:** Accepted
**Decision:** Optimistic projection is a pure reducer. Persistence, retry policy, cross-tab transport, and UI motion are adapters around it.

This makes race conditions testable with a deterministic clock and allows motion to be disabled under `prefers-reduced-motion` without changing correctness.

## D-005 — Make chaos deterministic

**Status:** Accepted
**Decision:** Failure scenarios use seeded pseudo-randomness and an event transcript.

Random failures look impressive but produce weak evidence because a reviewer cannot reproduce them. A seed plus transcript turns the demo into an executable incident report.

The outcome lane includes semantic scenario coordinates and the mutation attempt number while the idempotency key remains fixed. This distinction matters: keying a transient failure only by idempotency key would make every retry fail forever. Every new command gets its own random ID, so a refresh, a return to an earlier profile, or a second tab can never reuse one, while the same curated action sequence still produces the same first failure and later recovery on every replay.

Picking a profile restarts the command numbers at once, and new commands wait in the outbox until the server has confirmed the profile. Disabling the buttons until then would have been simpler, but it would freeze the interface on a slow network. A load, reset, or guided run that was requested before the pick cannot bring the older profile back.

## D-006 — Persist intent, never a half-truth

**Status:** Accepted

**Decision:** Persist only unsettled mutation records in IndexedDB and always refresh confirmed state from the API.

If a page closes while a command is in flight, the record is restored to `queued` with the same idempotency key. The server decides whether it is a new write or an idempotent replay. Restored records keep the order in which they were made; their command numbers cannot decide it, because every profile pick starts those numbers again. When a reset fails, the commands it interrupted are sent again the same way. Writes are upserted or deleted individually so an idle tab cannot erase another tab's outbox. Canonical state is not trusted merely because it was cached in a browser.

## D-007 — Merge cross-tab acknowledgements monotonically

**Status:** Accepted

**Decision:** Broadcast confirmed resources between same-origin tabs and accept only strictly newer versions.

The channel is a latency optimization, not a source of truth. Version monotonicity prevents a delayed tab message from rewinding confirmed state while the next API snapshot remains authoritative.

## D-008 — Harden the demonstration boundary

**Status:** Accepted

**Decision:** Validate commands with Zod, require the header idempotency key to equal the command ID, cap JSON bodies, disable framework disclosure, add security headers, and run a locked dependency audit in CI.

Authentication, tenant authorization, rate limiting, and a durable server-side command store are intentionally outside this focused demo. The [threat model](./docs/THREAT_MODEL.md) makes those production requirements explicit rather than implying the demo already provides them.

## D-009 — Isolate public demo state without inventing production tenancy

**Status:** Accepted
**Decision:** A browser-stable scenario UUID selects a private in-process context containing its canonical store, chaos profile, reset generation, replay index, and in-flight command map.

A public demo cannot use one global store: two reviewers would reset or corrupt each other’s evidence. The registry is bounded to 256 least-recently-used contexts, expires idle contexts after 30 minutes, and retains at most 512 settled idempotency results per context. Tabs intentionally share the browser scenario while keeping distinct command identities.

The alternative—claiming this as tenancy—was rejected. The UUID is not an authentication credential, and process-local state is not durable or horizontally shared. A production design would bind authenticated tenants to transactional storage and a distributed idempotency index; the demo solves concurrent presentation honestly and no more.

## D-010 — Make system truth the visual spectacle

**Status:** Accepted
**Decision:** The cinematic interface visualizes live engine data instead of decorating the product with unrelated media.

The Three.js truth tunnel renders canonical and projected releases as separate lanes. GSAP motion exposes the failure sequence as a scroll-controlled flight recorder, while `prefers-reduced-motion` removes nonessential movement without changing system behavior. The one-click hero scenario calls the real reset, chaos, reducer, API, retry, and acknowledgement path. Visual ambition therefore increases inspectability rather than hiding a thin implementation.

## AI assistance disclosure

OpenAI Codex was used for research, implementation assistance, test generation, and documentation. I remain responsible for understanding, validating, and explaining every decision. The final repository will include the exact verification commands and known limitations.
