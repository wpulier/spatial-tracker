import { library, interaction } from "./library.mjs";

export function getRecipe(id, setting) {
  const item = library.find((entry) => entry.id === id);
  if (!item) throw new RangeError("Unknown recipe " + id);
  if (setting !== undefined && (!Number.isFinite(setting) || setting < 10 || setting > 90)) {
    throw new RangeError("Recipe setting must be in the range 10 to 90");
  }
  return interaction(item, setting);
}
