# Entity Notes

[![HACS Default](https://img.shields.io/badge/HACS-Default-blue.svg)](https://github.com/hacs/default)
[![Latest release](https://img.shields.io/github/v/release/martindell/ha-entity-notes?display_name=tag&sort=semver)](https://github.com/martindell/ha-entity-notes/releases)

Add a simple “Notes” section to any entity’s **More info** dialog so you can keep device locations, maintenance hints, wiring details, and other context right where you need it.

**Upgrading to 4.0.0?** Back up Home Assistant and
read the [upgrade notes](README.md#upgrading-to-400) first. The editor,
note APIs and user-initiated actions now require an administrator. Dashboard
sharing and Jinja rendering start off, including on upgrades. Read actions
return results directly to callers. Never store secrets in notes.

![Screenshot](screenshot.png)

## Features

- Add notes to any entity (lights, sensors, switches, etc.)
- Notes persist across restarts
- Clean, auto-resizing input field
- Desktop & mobile friendly

## Installation

Published releases are available in the [HACS default repository](https://github.com/hacs/default).

1. In Home Assistant, open **HACS → Integrations**  
2. Search for **Entity Notes**  
3. Install the integration  
4. **Restart Home Assistant**

## Usage

1. Sign in as an administrator and open an entity's **More info** dialog.
2. Scroll to **Notes**  
3. Type your note and **Save** (use **Delete** to clear a note)

### Tips

- Empty notes are cleaned up automatically  
- Notes are stored locally in your HA instance  

## Support

- Report bugs or suggest features: [GitHub Issues](https://github.com/martindell/ha-entity-notes/issues)
