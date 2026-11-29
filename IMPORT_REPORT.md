# Full technician location cleanup

Source: technicians_full.xlsx (7,331 rows)

The cleaned import data was rebuilt from the original workbook. It does not treat arbitrary biography/tool-list text as location data.

## Verified totals
- Technicians: **7,331**
- Address/location field populated: **5,309**
- Street-number + street-type address patterns: **4,872**
- City fields retained/recovered as plausible: **6,494**
- State/region normalized: **7,065**
- State/region missing or uncertain: **266**
- Country normalized: **7,147**
- Country missing/uncertain: **184**
- Job-category values retained after removing location/obvious junk: **1,981**
- Records in US state codes including DC: **6,916**
- US state codes represented: **51 of 51 (50 states + DC)**
- Colorado (`CO`) records: **305**

## State/region distribution (normalized codes where recognized)
- NY: 1,056
- TX: 753
- FL: 662
- GA: 388
- CA: 361
- CO: 305
- VA: 255
- NJ: 253
- MD: 194
- PA: 191
- NC: 187
- TN: 181
- NV: 162
- OH: 144
- AZ: 137
- IL: 126
- MI: 124
- MA: 118
- IN: 97
- LA: 96
- WA: 96
- SC: 90
- AL: 83
- KY: 69
- CT: 62
- OR: 61
- MO: 58
- MN: 48
- WI: 48
- AR: 47
- UT: 45
- OK: 42
- ON: 38
- KS: 37
- MS: 36
- IA: 35
- NM: 35
- MH: 31
- NH: 26
- ID: 23
- NE: 22
- DE: 22
- WV: 21
- DC: 21
- ME: 18
- BC: 17
- RI: 16
- MT: 14
- AB: 14
- HI: 14
- WY: 13
- GJ: 10
- QC: 9
- SD: 8
- AK: 6
- VT: 6
- ND: 4
- NS: 4
- MB: 3
- SK: 3
- UP: 3
- HP: 3
- KA: 2
- PB: 2
- NL: 2
- DL: 2
- NB: 1
- HR: 1
- PE: 1
- WB: 1
- MP: 1
- KL: 1

## Country distribution
- United States: 6,913
- Canada: 92
- India: 61
- Italy: 21
- Tonga: 10
- Nigeria: 6
- Iceland: 6
- Sao Tome and Principe: 5
- Armenia: 4
- South Africa: 3
- Austria: 3
- Malaysia: 3
- Philippines: 2
- Guadeloupe: 2
- Pakistan: 2
- Kenya: 2
- Ireland: 1
- United Arab Emirates: 1
- Saudi Arabia: 1
- Zambia: 1
- France: 1
- Egypt: 1
- Spain: 1
- Ecuador: 1
- Dominican Republic: 1
- Botswana: 1
- Mexico: 1
- Bahamas: 1

## Data limitations
- The source workbook has no dedicated Bio column, so Bio remains blank rather than fabricated.
- Street-level address is only stored where a street-like address is recoverable. When unavailable, profile Address display falls back to City, State/Region, and Country if those are present.
- Missing or uncertain state/country/address information is left blank rather than invented.
- This package contains a clean import dataset and does not modify the original project or workbook. Use a fresh folder and database.
- The ZIP archive integrity check passed. Project automated tests were not rerun in this environment because project dependencies are not installed.
