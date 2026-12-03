/** Hiding a shape in the editor leaves its geometry in the exported mask. */
export function matchesAnnotationFilter(annotation, label = null) {
  return label === null || label === undefined || annotation?.label === label;
}

export function isAnnotationVisible(annotation, label = null) {
  return Boolean(annotation && !annotation.editor?.hidden && matchesAnnotationFilter(annotation, label));
}

export function isAnnotationEditable(annotation, label = null) {
  return isAnnotationVisible(annotation, label) && !annotation.editor?.locked;
}
