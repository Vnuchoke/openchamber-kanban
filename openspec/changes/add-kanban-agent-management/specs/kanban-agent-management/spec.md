# Kanban agent management

## Purpose

Let users and authorized agents coordinate software development work on the same Kanban board while keeping dispatch and acceptance explicit.

## ADDED Requirements

### Requirement: Shared card management

The board and native OpenCode tools SHALL expose the same card state. Authorized actors SHALL be able to list cards with project, status and search filters, read details by ID, create cards, edit them, move them, and delete cards with a separate permission.

#### Scenario: Agent creates and edits a card
- **WHEN** an authorized agent creates a card, reads it by ID, and edits or moves it using the current revision
- **THEN** the board and subsequent list and detail reads show the same card, fields, column and rank

#### Scenario: Explicit card-only deletion
- **WHEN** an authorized actor deletes a card with no active or uncertain attempt and no dependent cards
- **THEN** only the card is removed, any linked session and worktree remain intact, and the linked session is not automatically adopted again

#### Scenario: Deletion would strand work
- **WHEN** a card has dependent cards or an active or uncertain attempt
- **THEN** explicit deletion is refused with the blocker and no related resource changes

### Requirement: Concurrent writes and safe replay

Mutations SHALL reject stale revisions of affected state. An authorized retry with the same operation ID and identical input SHALL return the recorded outcome or the same in-flight operation without repeating its effects; changed input with that ID SHALL be rejected.

#### Scenario: Board edit wins a race
- **WHEN** an agent submits an edit based on a revision already changed by the board
- **THEN** the agent receives a conflict and the current authorized revision, and the board's edit is preserved

#### Scenario: Acknowledgement is lost
- **WHEN** a caller retries an already committed command with identical input and current authorization
- **THEN** it receives the original receipt and no duplicate card, launch or prompt is created

### Requirement: Dependency validity and readiness

Dependency edits SHALL reject duplicates, self-links, cycles and missing cards. Same-installation cross-project edges SHALL require read access to the prerequisite and edit access to the dependent. Admission SHALL require current read access and Done for every prerequisite. Edges SHALL transfer neither permissions nor data.

#### Scenario: Individually valid edits would form a cycle
- **WHEN** concurrent edits would together create a dependency cycle, including across projects
- **THEN** the cycle is not committed and at least one edit is rejected

#### Scenario: A prerequisite is no longer Done
- **WHEN** a prerequisite is reopened or is removed by confirmed external session reconciliation before a dependent launch is admitted
- **THEN** the dependent card is blocked with the reason until the prerequisite is accepted again or the dependency is explicitly removed

#### Scenario: Cross-project grant is revoked
- **WHEN** an authorized cross-project dependency loses its prerequisite read grant before a later admission
- **THEN** the launch is blocked with a generic dependency error that exposes no inaccessible card, project or graph path, even if the prerequisite was Done

#### Scenario: Project edit would bypass scope
- **WHEN** moving a card to another project would invalidate grants or the scope of a worktree, link or dependency
- **THEN** the change is refused without moving the card or disclosing inaccessible endpoints

### Requirement: Launch configuration and discovery

The card SHALL persist editable prompt, agent, exact provider/model, reasoning effort or variant, project and worktree selections. Authorized actors SHALL discover only permitted options. Admission SHALL freeze the checked selections; subsequent edits affect only future attempts. Unavailable or incompatible selections SHALL be refused without substitution.

#### Scenario: Selection changes after discovery
- **WHEN** a requested variant or canonical worktree becomes unavailable between discovery and dispatch
- **THEN** the request is refused with an actionable reason and no replacement model or directory is chosen

#### Scenario: Save before dispatch and edit after admission
- **WHEN** an authorized actor creates or edits the card's launch selections, explicitly dispatches it, then edits future selections
- **THEN** all selections persist across reload, neither save launches anything, the admitted attempt keeps its original selections, and a launch prompt edit does not rewrite the description

### Requirement: Explicit bounded dispatch

Only a separate, authorized dispatch request SHALL admit selected tasks. Admission SHALL recheck readiness and capacity, permitting independent tasks in distinct working directories to start in parallel within project and installation limits.

#### Scenario: Two ready tasks and one blocked task are selected
- **WHEN** a caller explicitly requests all three and two slots are free for distinct working directories
- **THEN** the ready tasks can run concurrently in distinct sessions and the caller receives a separate admission outcome for each card

#### Scenario: Reordering or acceptance changes readiness
- **WHEN** a card is moved, imported, updated by an event, or unblocked by a reviewer accepting its prerequisite
- **THEN** no execution is started without an explicit dispatch request

#### Scenario: Two requests compete for one checkout
- **WHEN** two admissions target the same canonical working directory or the same card
- **THEN** at most one active reservation is admitted and the other request receives a conflict

### Requirement: Scoped managed-session control

Start and Stop SHALL operate only within authorized project and worktree scope. Stop SHALL interrupt the verified managed session without deleting it. Tool Resume, when available, SHALL use that same session and preserve unanswered user questions and permission requests.

#### Scenario: User input is required
- **WHEN** a managed session is waiting for a user or cannot be proven safe to resume
- **THEN** Resume does not send a prompt or dismiss the request, and exposes the next step in Open Chat

#### Scenario: Safe tool Resume is unavailable on the host
- **WHEN** the host cannot guarantee that a concurrent pending ask is preserved
- **THEN** discovery does not offer tool Resume, and continuation is available only in the existing chat

#### Scenario: A launch or continuation outcome is uncertain
- **WHEN** the runtime loses the response after an external call may have taken effect
- **THEN** the attempt is reconciled by verified identity or reported as uncertain without blindly creating another session or resending a prompt

### Requirement: Attempt results and explicit acceptance

The UI and authorized orchestrator SHALL be able to read a bounded, attributed report by attempt ID, with outcome, changes or artifact references, verification and limitations. The bound executor SHALL be able to publish it explicitly. Runtime status SHALL NOT substitute for a report. Only the user or a lead with an explicit review grant SHALL accept a card into Done.

#### Scenario: Executor reports completion
- **WHEN** an executor publishes a result for its own attempt and the runtime confirms the turn ended
- **THEN** the result is available to the authorized orchestrator by attempt ID and the card enters Review unless already Done; no Done acceptance is inferred

#### Scenario: Turn ends without a report
- **WHEN** the runtime confirms turn end but no substantive report has been published
- **THEN** the result is marked missing and the turn status remains separate; no transcript is captured

#### Scenario: Scoped final answer is supported
- **WHEN** the host exposes an independently authorized final answer for the exact managed attempt without transcript access
- **THEN** any automatically surfaced answer is bounded and attributed to that attempt, with provenance distinct from explicit publication

#### Scenario: Reviewer accepts the current result
- **WHEN** the user or a lead with the review grant explicitly accepts the current card revision
- **THEN** the card moves to Done; an executor's report or a generic agent move to Done cannot perform this transition

### Requirement: Authorization and capability gating

Agent operations SHALL require a verified caller, active installation and project grant, and applicable OpenCode permissions. Authorization SHALL be checked before any effect, including deferred effects. Unsupported or unverified managed capabilities SHALL remain unavailable.

#### Scenario: Native permission allows or asks
- **WHEN** a scoped operation is preauthorized by OpenCode
- **THEN** there is no redundant board confirmation; an OpenCode ask is decided in the host and a denial is honored without another route

#### Scenario: Scope or grant is missing
- **WHEN** a caller tries to read a foreign project or access is revoked before a deferred operation
- **THEN** the action fails without exposing out-of-scope data or creating a new effect

### Requirement: Synchronization without an open board

Confirmed managed-session changes SHALL persist while the enabled, authorized host runs without a board open. The board, rail and tools SHALL read the latest recorded state after reconnect. Incomplete evidence SHALL NOT imply success, deletion or regression to an older attempt.

#### Scenario: A managed turn ends with all board views closed
- **WHEN** the host observes the attempt ending while the board is closed
- **THEN** the attempt result and Review state are persisted and available to authorized tools and mounted or reopened views

#### Scenario: An event is missed or arrives out of order
- **WHEN** the runtime reconnects or receives an event from an older attempt
- **THEN** the system reconciles against the known attempt and session, retains newer confirmed state and reports unknown where evidence is insufficient

#### Scenario: Streaming is unavailable
- **WHEN** the host has no suitable event stream but supports verified bounded service-side reconciliation
- **THEN** managed changes are still reconciled without any open view or transcript access

#### Scenario: Required managed capability is unavailable
- **WHEN** the host cannot establish scope and revocation, shared state, durable admission, scoped Start and Stop, exact selected options, substantive reports or background reconciliation
- **THEN** managed mode stays disabled and the existing manual board remains available

### Requirement: Existing board behavior survives upgrade

An upgrade SHALL preserve existing card identities, contents, ordering, links, preferences, attention markers, and legacy link reconciliation and orphan-adoption rules.

#### Scenario: Existing installation upgrades
- **WHEN** the user opens the upgraded board with existing tasks
- **THEN** the old cards and preferences remain usable without newly scheduled work, and incomplete session or worktree coverage cannot remove cards or links
