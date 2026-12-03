import assert from "node:assert/strict";
import test from "node:test";
import { measurementColumns, resultsCsv } from "../src/analytics/analytics-data.js";

test("width table formats by column while CSV keeps raw values and version-1 order", () => {
  const strand = { strand_id: 1200, n_measurements: 1, low_transect_count: true,
    mean_px: 1.123456789, median_px: 1, std_px: 0, min_px: 1, max_px: 2,
    centroid_y_px: 3, centroid_x_px: 4, strand_area_px: 5 };
  const result = { image_id: "strand,01", per_strand: [strand] };
  const calibration = { umPerPixel: 2 };
  const columns = measurementColumns(calibration);
  const mean = columns.find(column => column.name === "mean_um");
  assert.equal(mean.format(mean.read(strand)), "2.24691358");
  assert.equal(columns.find(column => column.name === "strand_id").format, undefined);
  const header = "image_id,strand_id,n_measurements,low_transect_count,mean_um,median_um,std_um,min_um,max_um,centroid_y_px,centroid_x_px,strand_area_px";
  assert.equal(resultsCsv(result, calibration), header + '\r\n"strand,01",1200,1,TRUE,2.246913578,2,0,2,4,3,4,5\r\n');
});
