// The ten minerals offered to agents, mapped to products already on the website.
// Photos, packaging and applications are read from the website's `products` collection.
// Only lab values the owners have confirmed with a report are listed here; everything else
// shows "Specification on request" in the portal.
export const PORTAL_MINERALS = [
  {
    key: "celestite",
    productId: "celestine-celestite-strontium-sulfate",
    confirmedSpec: { value: "92.20% SrSO₄", basis: "SGS Pakistan test of a submitted sample" },
  },
  { key: "feldspar", productId: "feldspar-soda-and-potash-percent-ceramic-tiles", grades: ["potash", "sodium", "glaze"] },
  { key: "bauxite", productId: "bauxite-alumina" },
  { key: "chrome_ore", productId: null }, // TODO: no product data on the website yet
  {
    key: "rock_phosphate",
    productId:
      "natural-rock-phosphate-phosphorite-ore-powder-24-to-32-run-of-mine-lumps-10-100-mm-crushed-granules-and-fine-ground-powder-100-200-mesh",
  },
  { key: "antimony_ore", productId: "antimony" },
  { key: "bentonite", productId: "bentonite" },
  { key: "silica_sand", productId: "silica-sand" },
  { key: "white_quartz", productId: "white-quartz" },
  { key: "himalayan_salt", productId: "salt" },
];

export const MINERAL_KEYS = PORTAL_MINERALS.map((m) => m.key);
