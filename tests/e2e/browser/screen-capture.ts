import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tokamaqDir } from "../../support/paths.mjs";

// Shell and plugin captures use the same drawn tree for Paper.
const capture = pathToFileURL(join(tokamaqDir, "e2e/browser/screen-capture.ts"));
export const { out, screen, shot } = await import(capture.href);
