import * as Schema from "effect/Schema";

export const ProjectGroup = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  projectKeys: Schema.Array(Schema.NonEmptyString),
  collapsed: Schema.Boolean,
});
export type ProjectGroup = typeof ProjectGroup.Type;

export type ProjectGroupEdit =
  | { type: "create"; id: string; name: string; projectKey: string }
  | { type: "move"; id: string | null; projectKey: string }
  | { type: "rename"; id: string; name: string }
  | { type: "toggle" | "remove"; id: string };

export function editProjectGroups(
  groups: readonly ProjectGroup[],
  edit: ProjectGroupEdit,
): readonly ProjectGroup[] {
  if ("name" in edit && !edit.name.trim()) return groups;
  if (edit.type === "move" && edit.id !== null && !groups.some((group) => group.id === edit.id))
    return groups;
  if (edit.type === "remove") return groups.filter((group) => group.id !== edit.id);
  const next = groups
    .map((group) => {
      if (edit.type === "create" || edit.type === "move") {
        const keys = group.projectKeys.filter((key) => key !== edit.projectKey);
        if (group.id === edit.id)
          return { ...group, projectKeys: [...keys, edit.projectKey], collapsed: false };
        return keys.length === group.projectKeys.length ? group : { ...group, projectKeys: keys };
      }
      if (group.id !== edit.id) return group;
      return edit.type === "rename"
        ? { ...group, name: edit.name.trim() }
        : { ...group, collapsed: !group.collapsed };
    })
    .filter((group) => group.projectKeys.length > 0);
  if (edit.type === "create")
    next.push({
      id: edit.id,
      name: edit.name.trim(),
      projectKeys: [edit.projectKey],
      collapsed: false,
    });
  return next;
}

export function groupForProject(groups: readonly ProjectGroup[], key: string) {
  return groups.find((group) => group.projectKeys.includes(key));
}
