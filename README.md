# ZTPF Run Report

Report over the ZTPF modules, built around the run group -- the unit an operator actually dispatches -- and pivotable onto the device. Filters, time scale and summary sit above both views and narrow one shared fact cube, so the numbers always describe the list beneath them. A run group's verdict is its own status field; steps in flight are counted from the step's own done flag. Every step expands to its rendered output report, and deep-links to its record. CSV exports for steps, devices, run groups and failures, plus a print-ready PDF.

A FortiSOAR widget (`ztpRunReport` 1.0.56). Package the folder that holds `info.json` as a `.tgz` and import it from the Widget Library.

MIT licensed.
