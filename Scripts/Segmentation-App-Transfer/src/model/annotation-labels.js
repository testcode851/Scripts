export const DEFAULT_ANNOTATION_LABELS = Object.freeze({
  polygon: "polygon",
  ellipse: "ellipse",
});

export const DEFAULT_TOOL_LABELS = Object.freeze({
  polygon: "polygon",
  rectangle: "rectangle",
  ellipse: "ellipse",
});

/** Fallback label when a drawing has no active class. */
export function getDefaultLabelForTool(tool) {
  const label = DEFAULT_TOOL_LABELS[tool];
  if (!label) throw new TypeError(`Unsupported drawing tool: ${tool}`);
  return label;
}

function getLabelStateKey(annotationType) {
  if (annotationType === "polygon") return "lastPolygonLabel";
  if (annotationType === "ellipse") return "lastEllipseLabel";
  throw new TypeError(`Unsupported annotation type: ${annotationType}`);
}

export function getRememberedAnnotationLabel(labelState, annotationType) {
  const stateKey = getLabelStateKey(annotationType);
  return labelState[stateKey] || DEFAULT_ANNOTATION_LABELS[annotationType];
}

export function rememberAnnotationLabel(labelState, annotationType, label) {
  const stateKey = getLabelStateKey(annotationType);
  const fallback = DEFAULT_ANNOTATION_LABELS[annotationType];
  labelState[stateKey] = typeof label === "string" && label.trim() ? label.trim() : fallback;
  return labelState[stateKey];
}
