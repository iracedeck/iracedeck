---
category: Features
weight: 66
---

Templates can now show the force your wheel's feedback tops out at with `{{ird.car.steeringMaxForce}}`, and the pages your dash displays are on with `{{ird.car.dashPage1}}` and `{{ird.car.dashPage2}}`. Others tell whether you are in your car (`{{ird.car.isDriverIn}}`) and in your pit stall, what the engine, ignition, pit limiter, push to pass and DRS are doing (such as `{{ird.car.engine}}` and `{{ird.car.drs}}`), what the session is for and whether it has gone green (`{{ird.session.kind}}`, `{{ird.session.hasStarted}}`), and the pit road's speed limit (`{{ird.pit.speedLimit}}`). See [Template Variables](/docs/features/template-variables/).
