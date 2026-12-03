import { measurementColumns } from "./analytics-data.js";

/** Render the supplied page of strands. Interactive views can configure row selection. */
export function renderMeasurementTable(table, imageId, strands, calibration, configureRow) {
  const document = table.ownerDocument;
  const columns = measurementColumns(calibration);
  const header = document.createElement("tr");
  for (const column of columns) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = column.name;
    header.append(cell);
  }
  table.querySelector("thead").replaceChildren(header);
  const body = document.createDocumentFragment();
  for (const strand of strands) {
    const row = document.createElement("tr");
    row.dataset.strandId = String(strand.strand_id);
    if (strand.low_transect_count) row.classList.add("analytics-low-count");
    configureRow?.(row, strand);
    for (const column of columns) {
      const cell = document.createElement("td");
      const value = column.read(strand, imageId);
      const text = value == null ? "—" : String(value);
      cell.textContent = column.format && typeof value === "number" ? column.format(value) : text;
      cell.title = value == null ? "No value" : String(value);
      row.append(cell);
    }
    body.append(row);
  }
  table.querySelector("tbody").replaceChildren(body);
}
