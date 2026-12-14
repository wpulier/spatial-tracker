// A fully local browser plugin. Replace this simple classifier with your own inference code.
export const light = {
  id: "light",
  model() {
    const id = "browser:exposure";
    return {
      categoryId: "exposure",
      needsRgba: true,
      descriptor: {
        id,
        modality: "exposure",
        label: "Light",
        shortLabel: "Light",
        location: "browser",
        runtime: "browser-cpu",
        available: true,
        status: "ready",
        statusDetail: "Local",
        notes: "Mean RGB",
      },
      isLoaded: () => true,
      isWarming: () => false,
      dispose() {},
      runFrame({ rgba160: pixels }) {
        if (!pixels?.length) return null;
        let total = 0;
        for (let i = 0; i < pixels.length; i += 4) total += pixels[i] + pixels[i + 1] + pixels[i + 2];
        const scalar = total / ((pixels.length / 4) * 3 * 255);
        return {
          customOutputs: { exposure: { engineId: id, scalar } },
          activeEngines: { exposure: id },
          routingStatus: {
            exposure: {
              requestedModelId: id,
              actualModelId: id,
              state: "live",
              epoch: 0,
              framesFromModel: 1,
              runtimeTag: "CPU",
              latencyMs: null,
            },
          },
        };
      },
    };
  },
  gesture: (frame) => (frame.customOutputs?.exposure?.scalar ?? 0) > 0.5,
};

export default {
  name: "A dark-to-bright transition fires once",
  plugins: [light],
  recipe: { version: 1, id: "light", capabilities: ["exposure"], bindings: { light: "illuminate" } },
  frames: [0.1, 0.9, 0.8].map((scalar, timestampMs) => ({
    timestampMs,
    customOutputs: { exposure: { scalar } },
  })),
  expected: ["illuminate"],
  evaluate: ({ events }) => (events[0]?.timestampMs === 1 ? [] : ["Late light event"]),
};
