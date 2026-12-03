export const failure = (status, name, message) => Object.assign(new Error(message), { status, name });
export const invalid = message => { throw failure(400, "ProjectStorageDataError", message); };

/** Translate shared schema validation failures into local project API errors. */
export function checked(validate, ...values) {
  try { return validate(...values); } catch (error) { invalid(error.message); }
}
