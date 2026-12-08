# Malé–Hulhumalé Storm Wind Simulation

Static site: open `index.html` in Chrome or Edge, or host the folder on GitHub Pages.

- `index.html` — map (MapLibre + Esri satellite), WebGL2 lattice-Boltzmann solver, sidebar.
- `data.js` — OpenStreetMap coastlines, buildings, Malé streets/open spaces/blocks, bridge + highway route, and a saved 8-model Open-Meteo forecast (used when the live fetch fails).

The page fetches a fresh forecast from Open-Meteo on load when it can.
Data: © OpenStreetMap contributors (ODbL); forecast Open-Meteo (CC BY 4.0); imagery © Esri and partners.
