## Inherited device notes in More Info

Turn on **Show device notes on entities** under **Settings → Devices & services → Entity Notes → Configure → Advanced**. When an entity has no note of its own, its More Info dialog can display an individual device note, or a shared device-type note if there is no individual note. The corresponding note type must be enabled.

Inherited notes are read-only. Use **Add entity note** for an override or **View device** to open the source device. This is opt-in and does not change saved notes or sharing settings.

Thanks to @hmakmur for suggesting this in #72.

## Updating

In HACS, update **Entity Notes**, restart Home Assistant and refresh your browser. For manual updates, back up Home Assistant and extract `entity_notes.zip` into `custom_components/entity_notes` before restarting.
