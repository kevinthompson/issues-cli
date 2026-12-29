export const issue = (id, fields = {}) => ({
  id,
  title: `Title of ${id}`,
  status: "todo",
  priority: 0,
  order: null,
  labels: [],
  blockedBy: [],
  ...fields,
});

export const plain = (lines) => lines.map((line) => line.replace(/\x1b\[[\d;]*m/g, "")).join("\n");
