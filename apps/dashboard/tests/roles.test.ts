import { describe, expect, test } from "vitest";

import { can, isAtLeastAdmin, isOwner } from "@/lib/roles";

describe("isAtLeastAdmin", () => {
  test("true for admin and owner", () => {
    expect(isAtLeastAdmin("admin")).toBe(true);
    expect(isAtLeastAdmin("owner")).toBe(true);
  });

  test("false for editor, guest, and empty values", () => {
    expect(isAtLeastAdmin("editor")).toBe(false);
    expect(isAtLeastAdmin("guest")).toBe(false);
    expect(isAtLeastAdmin(undefined)).toBe(false);
    expect(isAtLeastAdmin(null)).toBe(false);
  });
});

describe("isOwner", () => {
  test("true only for owner", () => {
    expect(isOwner("owner")).toBe(true);
    expect(isOwner("admin")).toBe(false);
    expect(isOwner("editor")).toBe(false);
  });
});

describe("can", () => {
  test("Write and Owner can review; Read and no role cannot", () => {
    expect(can("owner", "project:write")).toBe(true);
    expect(can("write", "project:write")).toBe(true);
    expect(can("read", "project:write")).toBe(false);
    expect(can(null, "project:write")).toBe(false);
  });

  test("only a project Owner can configure", () => {
    expect(can("owner", "project:configure")).toBe(true);
    expect(can("write", "project:configure")).toBe(false);
    expect(can("read", "project:configure")).toBe(false);
    expect(can(null, "project:configure")).toBe(false);
  });
});
