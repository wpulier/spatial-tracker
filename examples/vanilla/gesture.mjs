import { definePlugin, defineRecipe } from "spatial-tracker";

export const options = {
  recipe: defineRecipe({ version: 1, id: "slides", capabilities: ["hands"], bindings: { palm: "next" } }),
  plugins: [definePlugin({ id: "palm", gesture: (frame) => (frame.hands[0]?.openness ?? 0) > 0.65 })],
};
