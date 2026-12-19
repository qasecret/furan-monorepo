import { describe, expect, test } from "vitest";

import {
  can,
  effectiveProjectRole,
  projectRoleRank,
  projectRoleSchema,
  type ProjectPermission,
  type ProjectRole,
} from "./project-access.js";
import type { UserRole } from "./roles.js";

const eff = (
  globalRole: UserRole,
  grant: ProjectRole | null,
  bypassesMembership = false,
) => effectiveProjectRole({ globalRole, grant, bypassesMembership });

describe("project permissions", () => {
  test.each<[ProjectPermission, boolean, boolean, boolean]>([
    // permission, read, write, owner
    ["project:read", true, true, true],
    ["project:write", false, true, true],
    ["project:configure", false, false, true],
  ])("%s", (p, r, w, o) => {
    expect([can("read", p), can("write", p), can("owner", p)]).toEqual([
      r,
      w,
      o,
    ]);
    expect(can(null, p)).toBe(false);
  });

  test.each([
    ["undefined", undefined],
    ["a role this version does not know", "maintainer"],
    ["an empty string", ""],
    ["a name every object has", "constructor"],
    ["a method every object has", "toString"],
    ["the prototype key", "__proto__"],
  ])("%s is no permission, not an error", (_name, role) => {
    for (const p of [
      "project:read",
      "project:write",
      "project:configure",
    ] as const) {
      expect(can(role as ProjectRole | undefined, p)).toBe(false);
    }
  });

  test("projectRoleSchema accepts exactly the tiers, lowest to highest", () => {
    expect(projectRoleSchema.options).toEqual(["read", "write", "owner"]);
    expect(projectRoleSchema.safeParse("admin").success).toBe(false);
  });

  test("projectRoleRank orders read < write < owner", () => {
    expect(projectRoleRank("read")).toBeLessThan(projectRoleRank("write"));
    expect(projectRoleRank("write")).toBeLessThan(projectRoleRank("owner"));
  });
});

describe("effectiveProjectRole", () => {
  test("admin and owner sessions own every project", () => {
    expect(eff("admin", null, true)).toBe("owner");
    expect(eff("owner", null, true)).toBe("owner");
  });

  test("an admin without the bypass owns only projects with a grant", () => {
    expect(eff("admin", "read")).toBe("owner");
    expect(eff("admin", null)).toBeNull();
  });

  test("an editor has exactly the grant", () => {
    expect(eff("editor", "write")).toBe("write");
    expect(eff("editor", null)).toBeNull();
  });

  test("a guest is capped at read and needs a grant", () => {
    expect(eff("guest", "owner")).toBe("read");
    expect(eff("guest", null)).toBeNull();
  });

  test("bypassesMembership never lifts a non-admin", () => {
    expect(eff("editor", null, true)).toBeNull();
    expect(eff("guest", null, true)).toBeNull();
  });
});
