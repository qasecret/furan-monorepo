// Shared wording for the API's project-access errors, so the add, remove and
// role-change controls say the same thing. Keep the codes in sync with
// apps/api/src/lib/member-grants.ts.
export const ADMIN_GRANT_PROTECTED_MESSAGE =
  "Only an admin can change an admin's access.";

/** The text to show for a failed member mutation. */
export function memberErrorMessage(
  e: { message: string },
  fallback: string,
): string {
  if (e.message === "admin_grant_protected") {
    return ADMIN_GRANT_PROTECTED_MESSAGE;
  }
  return e.message || fallback;
}
