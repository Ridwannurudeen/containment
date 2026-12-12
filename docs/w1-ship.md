# W1 ship: shipment truth in the impact record

## Bug

`lookBack` (shared/engine.ts) adds a lot to `report.customers` only when one of
its results is flagged. That list is a review list. The impact record
(forge/ui/src/Impact.tsx) used it as the shipment lookup for the Lots table, so
a shipped lot whose results still conform read "None recorded as shipped".
Reproduced with mass-v3: GP-26Q1 is shipped to Fictional Customer A, conforms,
and showed no customer.

## Design

- Engine output stays as it is. `report.customers` and `report.held` keep their
  meaning (flagged shipped lots by customer, flagged unshipped lots) for every
  caller; the type now says so. Adding a field to the report body would change
  the look-back hash of every report.
- Shipment truth comes from `report.results`, which holds `lot`, `shipped` and
  `customer` for every measurement the lot rows are built from.
  `lotShipments(report)` in impact-record.ts is a pure helper returning, per
  lot, the measurements counted, how many were shipped, and the sorted
  customers of the shipped ones.
- Lot rules:
  - Customer (shipped) lists the customers of shipped measurements only, or
    "None". A customer on an unshipped measurement is an intended
    destination, not a shipment.
  - Shipped measurement without a customer: "customer not recorded", the
    engine's `NO_CUSTOMER` wording (a test pins the two equal; the UI cannot
    import engine values because the engine pulls in node:crypto).
  - Shipment reads "Shipped", "Not recorded as shipped", or for a partly
    shipped lot "2 of 3 measurements shipped".
- A separate Review column comes from the review lists: "Flagged measurement
  shipped: customer review" (`customers`), "Flagged measurement not shipped"
  (`held`), or "No flagged measurement". The section under the table is
  "Lots with a flagged measurement not shipped".
- The table lists `report.lots`, so a lot with no results inside the look-back
  window is not in it, as before.
- `RECORD_FORMAT` is now "asfound-impact-record/2": a corrected record never
  shares a hash or file name with a pre-fix one, so attaching it is not refused
  as already attached.
- The record hash already covers shipment truth: `record.report.results` is
  inside the hashed, canonical record and the downloaded JSON. The test that
  flips one result's customer and checks the hash changes is a regression pin;
  it passed before the fix too. Print prints the live article; download and
  attach serialise that same article to a file. The download/attach test is
  the one that fails if the fix is reverted.

## Tests (forge/ui/test/w1-ship.test.tsx)

Shipped and conforming (Q1), shipped and flagged (Q2), unshipped (Q4), shipped
with unknown customer (Q1 with customers removed in a cloned lab), partially
shipped lot, hash coverage, download and attach contents.
