export class MeasurementSaveOutcomeUnknown extends Error {
    constructor(cause) {
        super("Measurement save could not be confirmed.", { cause });
        this.name = "MeasurementSaveOutcomeUnknown";
    }
}
