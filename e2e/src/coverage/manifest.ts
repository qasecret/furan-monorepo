/**
 * The capability denominator for measured E2E coverage. Every test tags the
 * capability IDs it exercises (via `coverAnnotations`); the reporter renders an
 * `area → capability → covered? → pass/fail` matrix. `configGated: true` marks a
 * capability we deliberately don't run by default (real cloud VLM, real GitHub,
 * real Kotlin SDK when no JDK) so "not covered by choice" is distinct from
 * "not covered by oversight".
 */
export interface Capability {
  id: string;
  area: string;
  label: string;
  configGated?: boolean;
}

export const CAPABILITIES: Capability[] = [
  // deploy
  { id: "deploy.livez", area: "deploy", label: "liveness 200" },
  { id: "deploy.readyz", area: "deploy", label: "deep readiness all-ok" },
  { id: "deploy.openapi", area: "deploy", label: "openapi shape sane" },
  { id: "deploy.metrics", area: "deploy", label: "metrics scrape has hardening series" },
  { id: "deploy.proxy_large_upload", area: "deploy", label: ">1 MiB screenshot uploads through the single-origin proxy (/api/)" },
  // sdk
  { id: "sdk.virtual.happy", area: "sdk", label: "virtual-SDK create→upload→complete→verdict" },
  { id: "sdk.kotlin.smoke", area: "sdk", label: "real Kotlin SDK smoke", configGated: true },
  { id: "sdk.js.cli", area: "sdk", label: "furan CLI: verdicts, exit codes, folder mapping, one batch per ciBuildId" },
  { id: "sdk.js.regions", area: "sdk", label: "JS ignore region saved with a first baseline masks a later change" },
  { id: "sdk.js.playwright", area: "sdk", label: "@furan/playwright fixture: one batch across workers, a change fails its test" },
  // diff
  { id: "diff.identical_passes", area: "diff", label: "identical → passed" },
  { id: "diff.engine.odiff", area: "diff", label: "odiff engine diff" },
  { id: "diff.engine.pixelmatch", area: "diff", label: "pixelmatch engine diff" },
  { id: "diff.engine.looks_same", area: "diff", label: "looks-same engine diff" },
  { id: "diff.axe_a11y", area: "diff", label: "axe a11y regions" },
  { id: "diff.ignore_region", area: "diff", label: "ignore region suppresses diff" },
  { id: "diff.layout_match", area: "diff", label: "layout match-level suppresses shift" },
  { id: "diff.vlm_invoked", area: "diff", label: "VLM layer invoked + persisted", configGated: true },
  { id: "diff.step_failure", area: "diff", label: "a corrupt screenshot fails only its step (Diff failed + reason; the run unresolved)" },
  // rbac
  { id: "rbac.owner_all_gates", area: "rbac", label: "owner passes admin gates" },
  { id: "rbac.editor_scoped", area: "rbac", label: "editor blocked from admin, allowed on member project" },
  { id: "rbac.guest_rejected", area: "rbac", label: "guest rejected from admin gates" },
  { id: "rbac.guest_read_only", area: "rbac", label: "guest views a project they are on; a write is refused (insufficient_project_role)" },
  { id: "rbac.guest_no_grant", area: "rbac", label: "guest has no access to a project they are not on (not_a_project_member)" },
  { id: "rbac.jwt_and_pat", area: "rbac", label: "JWT + PAT both authenticate" },
  { id: "rbac.deactivation", area: "rbac", label: "deactivation effective next request" },
  { id: "rbac.sod", area: "rbac", label: "last_owner / last_admin / owner_protected" },
  // branch / baseline / auto-rules / retention
  { id: "branch.first_baseline", area: "branch", label: "manual first-baseline default" },
  { id: "branch.parent_fallback", area: "branch", label: "parent-PR single-hop fallback" },
  { id: "branch.cross_merge", area: "branch", label: "cross-branch merge fan-out" },
  { id: "branch.auto_rule", area: "branch", label: "auto-rule resolves known diff" },
  { id: "branch.retention", area: "branch", label: "retention TTL + orphan reconcile" },
  // review
  { id: "review.partial_approval", area: "review", label: "approving some steps of a multi-step test leaves the run unresolved" },
  { id: "review.undo", area: "review", label: "undoing an approval restores the step and the run" },
  { id: "review.ui_flow", area: "review", label: "dashboard: A approves a step, Ctrl+Z undoes it, Approve pending confirms and approves the rest" },
  { id: "review.loop", area: "review", label: "dashboard: Start reviewing walks a batch, hands off to the next batch and ends All caught up" },
  { id: "review.keyboard", area: "review", label: "dashboard: a reviewer clears a batch with the keyboard only" },
  { id: "review.viewer_compare", area: "review", label: "dashboard: comparison modes draw the right pixels" },
  { id: "review.viewer_step", area: "review", label: "dashboard: the viewer reads one step (runs.getStep) and its neighbours ahead, never the batch" },
  // storage
  { id: "storage.s3_roundtrip", area: "storage", label: "S3 serve screenshot through UI/proxy" },
  { id: "storage.hdd_roundtrip", area: "storage", label: "HDD serve screenshot through UI/proxy" },
  // ui
  { id: "ui.login", area: "ui", label: "dashboard login → landing" },
  { id: "ui.builds_list", area: "ui", label: "builds list renders + SSE update" },
  { id: "ui.diff_viewer", area: "ui", label: "diff viewer opens" },
  { id: "ui.admin_surfaces", area: "ui", label: "admin members/projects/auto-rules/settings" },
];
