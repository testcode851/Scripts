export function bindFeatureFileEvents({
  elements,
  listen,
  FileReaderType,
  alertFn,
  actions,
}) {
  let fileRequest = 0;
  listen(elements.imageInput, "change", (event) => {
    const [file] = event.target.files;
    if (!file) return;
    fileRequest += 1;
    actions.cancelAnnotationImport?.();
    if (!actions.loadImage(file)) {
      event.target.value = "";
    }
  });

  listen(elements.jsonInput, "change", (event) => {
    const [file] = event.target.files;
    if (!file) return;
    event.target.value = "";
    const request = ++fileRequest;
    const importGeneration = actions.getImportGeneration?.();
    const isCurrent = () => request === fileRequest && importGeneration === actions.getImportGeneration?.();
    actions.cancelAnnotationImport?.();
    const problem = actions.getAnnotationImportProblem?.();
    if (problem) {
      alertFn(problem);
      return;
    }
    const targetImage = actions.getAnnotationImportTarget?.();
    const reader = new FileReaderType();
    reader.onload = async () => {
      if (!isCurrent()) return;
      let data;
      try {
        data = JSON.parse(reader.result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        alertFn(`Could not parse JSON: ${message}`);
        return;
      }

      try {
        if (data?.image_base64 == null) {
          const targetProblem = actions.getAnnotationImportProblem?.(targetImage);
          if (targetProblem) throw new Error(targetProblem);
        }
        await actions.loadAnnotationData(data);
      } catch (error) {
        if (!isCurrent()) return;
        const message = error instanceof Error ? error.message : String(error);
        alertFn(`Could not import annotations: ${message}`);
      }
    };
    reader.onerror = () => {
      if (isCurrent()) alertFn("Could not read the JSON file.");
    };
    reader.readAsText(file);
  });
}
