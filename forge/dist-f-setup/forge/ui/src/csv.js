import { parseMeasurement } from "../../src/records.js";
export const CSV_HEADER = "id,instrumentId,at,value,lot";
const COLUMNS = CSV_HEADER.split(",");
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 500;
function csvRows(text) {
    const rows = [];
    let cells = [];
    let cell = "";
    let quoted = false;
    let closed = false;
    let started = false;
    let line = 1;
    let row = 1;
    function finishRow() {
        rows.push({ cells: [...cells, cell], row });
        if (rows.length > MAX_ROWS + 1)
            throw new Error(`Row ${row}: CSV allows at most 500 measurement rows.`);
        cells = [];
        cell = "";
        closed = false;
        started = false;
    }
    for (let index = text.charCodeAt(0) === 0xfeff ? 1 : 0; index < text.length; index++) {
        const character = text[index];
        if (quoted) {
            if (character === '"') {
                if (text[index + 1] === '"') {
                    cell += '"';
                    index++;
                }
                else {
                    quoted = false;
                    closed = true;
                }
            }
            else {
                cell += character;
                if (character === "\r") {
                    if (text[index + 1] === "\n")
                        cell += text[++index];
                    line++;
                }
                else if (character === "\n")
                    line++;
            }
            continue;
        }
        if (character === ",") {
            cells.push(cell);
            cell = "";
            closed = false;
            started = true;
        }
        else if (character === "\r" || character === "\n") {
            finishRow();
            if (character === "\r" && text[index + 1] === "\n")
                index++;
            line++;
            row = line;
        }
        else if (character === '"' && cell === "" && !closed) {
            quoted = true;
            started = true;
        }
        else {
            if (closed || character === '"')
                throw new Error(`Row ${row}: malformed CSV quoting.`);
            cell += character;
            started = true;
        }
    }
    if (quoted)
        throw new Error(`Row ${row}: unterminated CSV quoted cell.`);
    if (started)
        finishRow();
    return rows;
}
export function parseMeasurementCsv(text, records) {
    if (text.length > MAX_BYTES ||
        new TextEncoder().encode(text).length > MAX_BYTES)
        throw new Error("CSV must be no larger than 256 KiB (UTF-8).");
    const [header, ...rows] = csvRows(text);
    if (!header ||
        header.cells.length !== COLUMNS.length ||
        COLUMNS.some((column) => header.cells.filter((cell) => cell === column).length !== 1))
        throw new Error(`Row 1: CSV header must contain ${CSV_HEADER} once each, with no unknown columns.`);
    if (rows.length === 0)
        throw new Error("Row 2: CSV must contain at least one measurement row.");
    const ids = new Set();
    return rows.map(({ cells, row }) => {
        try {
            if (cells.length !== COLUMNS.length)
                throw new Error(`Expected ${COLUMNS.length} columns; received ${cells.length}.`);
            const fields = Object.fromEntries(header.cells.map((column, index) => [column, cells[index]]));
            const rawValue = fields.value.trim();
            if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(rawValue) ||
                !Number.isFinite(Number(rawValue)))
                throw new Error("Invalid value: use a finite decimal number.");
            const instruments = records.filter((record) => record.kind === "instrument" &&
                record.data.id === fields.instrumentId);
            if (instruments.length === 0)
                throw new Error("Unknown instrumentId.");
            if (instruments.length !== 1)
                throw new Error("Ambiguous instrumentId in the lab records.");
            const lots = records.filter((record) => record.kind === "lot" && record.data.id === fields.lot);
            if (lots.length === 0)
                throw new Error("Unknown lot.");
            if (lots.length !== 1 || lots[0].kind !== "lot")
                throw new Error("Ambiguous lot in the lab records.");
            const lot = lots[0].data;
            const specifications = lot.specifications.filter((spec) => spec.instrumentId === fields.instrumentId);
            if (!lot.instrumentIds.includes(fields.instrumentId) ||
                specifications.length === 0)
                throw new Error("No release specification for this instrument in the selected lot.");
            if (specifications.length !== 1)
                throw new Error("Ambiguous release specification for this lot and instrument.");
            const specification = specifications[0];
            const measurement = parseMeasurement({
                id: fields.id,
                instrumentId: fields.instrumentId,
                at: fields.at,
                value: Number(rawValue),
                lower: specification.lower,
                upper: specification.upper,
                U: specification.U,
                k: specification.k,
                decisionRule: specification.decisionRule,
                lot: fields.lot,
                customer: lot.customer,
                shipped: lot.shipped,
            });
            if (ids.has(measurement.id))
                throw new Error("Duplicate measurement id.");
            ids.add(measurement.id);
            return measurement;
        }
        catch (error) {
            if (!(error instanceof Error))
                throw error;
            throw new Error(`Row ${row}: ${error.message}`);
        }
    });
}
