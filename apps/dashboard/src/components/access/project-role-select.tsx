"use client";

import type { ProjectRole } from "@furan/shared-types";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/cn";

const OPTIONS: { value: ProjectRole; label: string; description: string }[] = [
  { value: "read", label: "Read", description: "View builds and diffs" },
  {
    value: "write",
    label: "Write",
    description: "Also approve, reject and upload",
  },
  {
    value: "owner",
    label: "Owner",
    description: "Also change settings and manage access",
  },
];

interface ProjectRoleSelectProps {
  value: ProjectRole;
  onChange: (role: ProjectRole) => void;
  /** Says whose role, or which project's role, this sets. */
  label: string;
  disabled?: boolean;
  /** A guest can only view: the picker is fixed at Read. */
  guest?: boolean;
  /** Set false when the caller shows "Guests can only view." itself. */
  showGuestNote?: boolean;
  className?: string;
  "data-testid"?: string;
}

export function ProjectRoleSelect({
  value,
  onChange,
  label,
  disabled = false,
  guest = false,
  showGuestNote = true,
  className,
  "data-testid": testId,
}: ProjectRoleSelectProps) {
  const shown: ProjectRole = guest ? "read" : value;
  const shownLabel = OPTIONS.find((o) => o.value === shown)?.label ?? shown;

  return (
    <div className={cn("min-w-0", className)}>
      <Select
        value={shown}
        onValueChange={(v) => onChange(v as ProjectRole)}
        disabled={disabled || guest}
      >
        <SelectTrigger aria-label={label} data-testid={testId}>
          {/* Explicit children keep the closed control to the short label;
              the description lives in the open list only. */}
          <SelectValue>{shownLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              <span className="flex flex-col">
                <span>{o.label}</span>
                <span className="text-xs text-fg-muted">{o.description}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {guest && showGuestNote ? (
        <p className="mt-1 text-xs text-fg-muted">Guests can only view.</p>
      ) : null}
    </div>
  );
}
