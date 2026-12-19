import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ProjectRoleSelect } from "../src/components/access/project-role-select";

afterEach(cleanup);

describe("ProjectRoleSelect", () => {
  test("offers Read, Write and Owner with their descriptions", async () => {
    const user = userEvent.setup();
    render(
      <ProjectRoleSelect value="write" onChange={vi.fn()} label="Role in X" />,
    );
    await user.click(screen.getByRole("combobox", { name: "Role in X" }));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0]?.textContent).toContain("Read");
    expect(options[0]?.textContent).toContain("View builds and diffs");
    expect(options[1]?.textContent).toContain(
      "Also approve, reject and upload",
    );
    expect(options[2]?.textContent).toContain(
      "Also change settings and manage access",
    );
  });

  test("the closed control shows only the short label", () => {
    render(
      <ProjectRoleSelect value="write" onChange={vi.fn()} label="Role in X" />,
    );
    const trigger = screen.getByRole("combobox", { name: "Role in X" });
    expect(trigger.textContent).toBe("Write");
  });

  test("choosing an option calls onChange with the role", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ProjectRoleSelect value="write" onChange={onChange} label="Role in X" />,
    );
    await user.click(screen.getByRole("combobox", { name: "Role in X" }));
    await user.click(screen.getByRole("option", { name: /^Owner/ }));
    expect(onChange).toHaveBeenCalledWith("owner");
  });

  test("guest is fixed at Read, disabled, with the note", () => {
    render(
      <ProjectRoleSelect
        value="owner"
        onChange={vi.fn()}
        label="Role in X"
        guest
      />,
    );
    const trigger = screen.getByRole("combobox", {
      name: "Role in X",
    }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    expect(trigger.textContent).toBe("Read");
    expect(screen.getByText("Guests can only view.")).toBeDefined();
  });
});
