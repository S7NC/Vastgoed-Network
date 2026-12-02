import type * as MapLibre from "maplibre-gl";
import { findLocations, type LocationMatch } from "./geocoding";
import { t } from "./i18n";
import "../assets/css/location-picker.css";

let dispose: (() => void) | undefined;

export function mountLocationPicker(form: HTMLFormElement) {
  dispose?.();
  const location = form.elements.namedItem("location") as HTMLInputElement;
  const country = form.elements.namedItem("country") as
    HTMLInputElement | HTMLSelectElement;
  const latitude = form.elements.namedItem("latitude") as HTMLInputElement;
  const longitude = form.elements.namedItem("longitude") as HTMLInputElement;
  const panel = document.createElement("section");
  panel.className = "location-picker";
  panel.setAttribute("aria-label", "Property map location");
  panel.innerHTML =
    '<h3>Locate your property</h3><p class="muted">Find the property address on the map, then confirm or adjust the pin. Lookup sends the location above to OpenStreetMap. Confirmed coordinates are public. You can also enter coordinates manually.</p><button type="button" class="button-secondary" id="find-property-location">Find on map</button><p class="location-status" role="status" aria-live="polite"></p><div class="location-matches"></div><div class="location-review" hidden><p class="location-candidate" data-user-content></p><div class="location-map" aria-label="Adjust property location on map"></div><p class="muted">Drag the pin or click the map to adjust. Only confirm a location you want to make public.</p><button type="button" class="button-secondary" id="confirm-property-location">Confirm property location</button></div><p class="muted">Address search: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">&copy; OpenStreetMap contributors</a> &middot; <a href="https://operations.osmfoundation.org/policies/nominatim/" target="_blank" rel="noopener noreferrer">Nominatim usage policy</a></p>';
  const host = form.querySelector("[data-publication-location-map]");
  if (host) host.append(panel);
  else
    form.querySelector('[name="description"]')!.closest("label")!.before(panel);
  const button = panel.querySelector<HTMLButtonElement>(
    "#find-property-location",
  )!;
  const status = panel.querySelector<HTMLElement>(".location-status")!;
  const matches = panel.querySelector<HTMLElement>(".location-matches")!;
  const review = panel.querySelector<HTMLElement>(".location-review")!;
  const candidateLabel = panel.querySelector<HTMLElement>(
    ".location-candidate",
  )!;
  const mapContainer = panel.querySelector<HTMLElement>(".location-map")!;
  let map: MapLibre.Map | undefined;
  let marker: MapLibre.Marker | undefined;
  let candidate: LocationMatch | undefined;
  let version = 0;
  let dead = false;
  const observer = new ResizeObserver(() => map?.resize());
  observer.observe(mapContainer);
  dispose = () => {
    dead = true;
    version++;
    observer.disconnect();
    map?.remove();
  };
  const showCoordinates = () => {
    if (candidate)
      candidateLabel.textContent = `${candidate.label} (${candidate.latitude.toFixed(5)}, ${candidate.longitude.toFixed(5)})`;
  };
  const reset = () => {
    version++;
    candidate = undefined;
    review.hidden = true;
    matches.replaceChildren();
    location.setCustomValidity("");
    status.textContent =
      "Location changed. Look up the address again or review your manual coordinates.";
  };
  location.addEventListener("input", reset);
  country.addEventListener("input", reset);
  const clearCoordinates = () => {
    latitude.value = "";
    longitude.value = "";
  };
  location.addEventListener("input", clearCoordinates);
  country.addEventListener("input", clearCoordinates);
  country.addEventListener("change", (event) => {
    if (event instanceof CustomEvent && event.detail?.confirmedLocation) return;
    reset();
    clearCoordinates();
  });
  for (const input of [latitude, longitude])
    input.addEventListener("input", reset);
  button.addEventListener("click", async () => {
    const request = ++version;
    button.disabled = true;
    matches.replaceChildren();
    review.hidden = true;
    candidate = undefined;
    location.setCustomValidity("");
    status.textContent = "Finding your property address...";
    try {
      const results = await findLocations(location.value, country.value);
      if (dead || request !== version) return;
      status.textContent = results.length
        ? "Choose a matching address, then confirm its map pin."
        : "No matching address found. Try a more complete address or enter coordinates manually.";
      for (const result of results) {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "button-secondary";
        choice.textContent = result.label;
        choice.setAttribute("data-user-content", "");
        matches.append(choice);
        choice.addEventListener("click", async () => {
          candidate = { ...result };
          const selection = candidate;
          review.hidden = false;
          location.setCustomValidity(
            t(
              "Confirm the selected property location or enter coordinates manually.",
            ),
          );
          showCoordinates();
          status.textContent =
            "Review the pin, then confirm. Coordinates have not been added yet.";
          try {
            const { maplibregl } = await import("./map");
            if (dead || request !== version || candidate !== selection) return;
            if (!map) {
              map = new maplibregl.Map({
                container: mapContainer,
                style: "https://tiles.openfreemap.org/styles/liberty",
                center: [result.longitude, result.latitude],
                zoom: 14,
              });
              map.addControl(new maplibregl.NavigationControl(), "top-right");
              marker = new maplibregl.Marker({ draggable: true })
                .setLngLat([result.longitude, result.latitude])
                .addTo(map);
              const move = (point: MapLibre.LngLat) => {
                if (!candidate) return;
                candidate.latitude = Math.max(-90, Math.min(90, point.lat));
                candidate.longitude =
                  ((((point.lng + 180) % 360) + 360) % 360) - 180;
                // A moved pin has no reverse-geocoded country or region.
                candidate.country = "";
                marker!.setLngLat([candidate.longitude, candidate.latitude]);
                showCoordinates();
              };
              marker.on("dragend", () => move(marker!.getLngLat()));
              map.on("click", (event) => move(event.lngLat));
            } else {
              marker!.setLngLat([result.longitude, result.latitude]);
              map.jumpTo({
                center: [result.longitude, result.latitude],
                zoom: 14,
              });
              map.resize();
            }
          } catch {
            if (!dead && request === version)
              status.textContent =
                "Map unavailable. Review the address and coordinates above before confirming, or enter coordinates manually.";
          }
        });
      }
    } catch (error) {
      if (!dead && request === version)
        status.textContent =
          error instanceof Error
            ? error.message
            : "Address lookup failed. Enter coordinates manually.";
    } finally {
      if (!dead) button.disabled = false;
    }
  });
  panel
    .querySelector("#confirm-property-location")!
    .addEventListener("click", () => {
      if (!candidate) return;
      latitude.value = candidate.latitude.toFixed(6);
      longitude.value = candidate.longitude.toFixed(6);
      const precision = form.elements.namedItem("location_precision") as
        HTMLInputElement | HTMLSelectElement | null;
      if (precision) precision.value = "exact";
      if (candidate.country) {
        if (
          country instanceof HTMLSelectElement &&
          ![...country.options].some(
            (option) => option.value === candidate!.country,
          )
        ) {
          const option = new Option(candidate.country, candidate.country);
          option.dataset.userContent = "";
          country.add(option);
        }
        country.value = candidate.country;
        country.dispatchEvent(
          new CustomEvent("change", {
            bubbles: true,
            detail: { confirmedLocation: true },
          }),
        );
      }
      location.setCustomValidity("");
      status.textContent = t(
        "Property location confirmed: {latitude}, {longitude}. These coordinates will be public.",
        { latitude: latitude.value, longitude: longitude.value },
      );
      review.hidden = true;
      matches.replaceChildren();
      candidate = undefined;
      latitude.dispatchEvent(new Event("change", { bubbles: true }));
    });
  return { panel };
}
