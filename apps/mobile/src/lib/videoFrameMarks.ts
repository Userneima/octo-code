export type Point = { readonly x: number; readonly y: number };
export type FrameMark = { readonly id: number } & (
  | { readonly tool: "pen"; readonly d: string }
  | { readonly tool: "arrow"; readonly start: Point; readonly end: Point }
  | { readonly tool: "text"; readonly at: Point; readonly text: string }
);

export function arrowPath(start: Point, end: Point, size: number) {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const angle = Math.atan2(dy, dx);
  const head = Math.min(Math.hypot(dx, dy) * 0.42, size);
  const wing = (angle: number) =>
    `${end.x - head * Math.cos(angle)} ${end.y - head * Math.sin(angle)}`;
  return `M${start.x} ${start.y} L${end.x} ${end.y} M${wing(angle - 0.52)} L${end.x} ${end.y} L${wing(angle + 0.52)}`;
}

export function extendMark(mark: FrameMark, at: Point): FrameMark {
  if (mark.tool === "text") return { ...mark, at };
  if (mark.tool === "arrow") return { ...mark, end: at };
  return { ...mark, d: `${mark.d} L${at.x.toFixed(1)} ${at.y.toFixed(1)}` };
}
