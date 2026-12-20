<script setup lang="ts">
/**
 * Controller Mapping Dialog Component
 *
 * Allows users to customize button mapping for their gamepad or keyboard.
 * Supports both gamepad buttons and keyboard keys for maximum compatibility.
 * Continuously polls for gamepad detection (required by Gamepad API).
 */
import { ref, computed, onMounted, onUnmounted, watch } from "vue";
import retroarchApi, {
  type ControllerProfile,
  type GroupElement,
  type ButtonMapping,
} from "@/services/api/retroarch";
import PlatformIcon from "@/components/common/Platform/PlatformIcon.vue";

/** Component props */
const props = defineProps<{
  modelValue: boolean;
  platform: string;
  core: string;
  container?: HTMLElement;
  needsRotation?: boolean;
}>();

/** Component events */
const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  mappingChanged: [mapping: ButtonMapping];
}>();

/** Dialog visibility (v-model) */
const dialogVisible = computed({
  get: () => props.modelValue,
  set: (val) => emit("update:modelValue", val),
});

/** Controller profile data */
const controllerProfile = ref<ControllerProfile | null>(null);

/** Current button mapping: input identifier -> console button name */
const buttonMapping = ref<ButtonMapping>({
  buttons: {},
  axes: {},
});

/** Loading state */
const loading = ref(true);

/** Error message */
const error = ref<string | null>(null);

/** Console button currently being mapped (waiting for input) */
const mappingButton = ref<string | null>(null);

/** All detected gamepads (non-null only) */
const detectedGamepads = ref<Gamepad[]>([]);

/** Currently selected gamepad index in detectedGamepads array */
const selectedGamepadIndex = ref<number>(0);

/** Current gamepad (computed from selection) */
const gamepad = computed(() => detectedGamepads.value[selectedGamepadIndex.value] || null);

/** Previous button states for change detection (per gamepad) */
const prevButtonStates = ref<Map<number, boolean[]>>(new Map());

/** Animation frame ID for input polling during mapping */
let inputPollFrame: number | null = null;

/** Animation frame ID for gamepad detection polling */
let detectionPollFrame: number | null = null;

/** Whether detection polling is active */
const isPollingForDetection = ref(false);

/**
 * Load controller profile and user's button mapping.
 */
async function loadData() {
  loading.value = true;
  error.value = null;

  try {
    const profileResponse = await retroarchApi.getControllerProfile(props.platform);
    controllerProfile.value = profileResponse.data;

    const mappingResponse = await retroarchApi.getButtonMapping(props.core);
    if (mappingResponse.data) {
      buttonMapping.value = mappingResponse.data;
    } else {
      buttonMapping.value = {
        buttons: { ...controllerProfile.value.default_mapping.buttons },
        axes: { ...controllerProfile.value.default_mapping.axes },
      };
    }
  } catch (err) {
    console.error("[ControllerMapping] Failed to load data:", err);
    error.value = "Failed to load controller profile";
  } finally {
    loading.value = false;
  }
}

/**
 * Update the list of detected gamepads.
 * Called continuously via requestAnimationFrame.
 */
function updateGamepads() {
  const gps = navigator.getGamepads();
  const detected: Gamepad[] = [];

  for (const gp of gps) {
    if (gp && gp.connected) {
      detected.push(gp);
    }
  }

  detectedGamepads.value = detected;

  // If selected index is out of bounds, reset to 0
  if (selectedGamepadIndex.value >= detected.length) {
    selectedGamepadIndex.value = 0;
  }
}

/**
 * Start continuous polling for gamepad detection.
 * Required because Gamepad API doesn't always fire connect events for Bluetooth.
 */
function startDetectionPolling() {
  if (isPollingForDetection.value) return;
  isPollingForDetection.value = true;

  function poll() {
    updateGamepads();
    if (isPollingForDetection.value) {
      detectionPollFrame = requestAnimationFrame(poll);
    }
  }
  poll();
}

/**
 * Stop detection polling.
 */
function stopDetectionPolling() {
  isPollingForDetection.value = false;
  if (detectionPollFrame !== null) {
    cancelAnimationFrame(detectionPollFrame);
    detectionPollFrame = null;
  }
}

/**
 * Get the input identifier that is mapped to a console button.
 * Format: "gp:X" for gamepad button X, "kb:KeyCode" for keyboard
 */
function getInputForConsole(consoleButton: string): string | null {
  for (const [inputId, mappedConsoleBtn] of Object.entries(buttonMapping.value.buttons)) {
    if (mappedConsoleBtn === consoleButton) {
      return inputId;
    }
  }
  return null;
}

/**
 * Get display text for a mapped button.
 */
function getMappedButtonDisplay(consoleButton: string): string {
  const inputId = getInputForConsole(consoleButton);
  if (!inputId) return "Not mapped";

  if (inputId.startsWith("kb:")) {
    return `Key: ${inputId.substring(3)}`;
  } else if (inputId.startsWith("gp:")) {
    return `Gamepad ${inputId.substring(3)}`;
  } else {
    // Legacy format (just number)
    return `Gamepad ${inputId}`;
  }
}

/**
 * Start mapping a console button - wait for gamepad or keyboard input.
 */
function startMapping(consoleButton: string) {
  mappingButton.value = consoleButton;

  // Initialize previous button states for all gamepads
  prevButtonStates.value.clear();
  for (const gp of detectedGamepads.value) {
    prevButtonStates.value.set(gp.index, gp.buttons.map(b => b.pressed));
  }

  startInputPolling();
  window.addEventListener("keydown", onKeyDown, true);
}

/**
 * Cancel the current mapping operation.
 */
function cancelMapping() {
  mappingButton.value = null;
  stopInputPolling();
  window.removeEventListener("keydown", onKeyDown, true);
}

/**
 * Assign an input to the current console button.
 * @param inputId - Input identifier (e.g., "gp:0" or "kb:KeyA")
 */
function assignInput(inputId: string) {
  if (!mappingButton.value) return;

  const consoleButton = mappingButton.value;

  // Remove any previous mapping that used this input
  for (const [key] of Object.entries(buttonMapping.value.buttons)) {
    if (key === inputId) {
      delete buttonMapping.value.buttons[key];
    }
  }

  // Remove any previous mapping for this console button
  for (const [key, value] of Object.entries(buttonMapping.value.buttons)) {
    if (value === consoleButton) {
      delete buttonMapping.value.buttons[key];
    }
  }

  // Add new mapping
  buttonMapping.value.buttons[inputId] = consoleButton;

  mappingButton.value = null;
  stopInputPolling();
  window.removeEventListener("keydown", onKeyDown, true);
}

/**
 * Clear mapping for a specific console button.
 */
function clearMapping(consoleButton: string) {
  for (const [key, value] of Object.entries(buttonMapping.value.buttons)) {
    if (value === consoleButton) {
      delete buttonMapping.value.buttons[key];
      break;
    }
  }
}

/**
 * Reset mapping to defaults from the controller profile.
 */
function resetToDefaults() {
  if (!controllerProfile.value) return;

  buttonMapping.value = {
    buttons: { ...controllerProfile.value.default_mapping.buttons },
    axes: { ...controllerProfile.value.default_mapping.axes },
  };
}

/**
 * Save the current mapping to the backend.
 */
async function saveMapping() {
  try {
    await retroarchApi.updateButtonMapping(props.core, buttonMapping.value);
    emit("mappingChanged", buttonMapping.value);
    dialogVisible.value = false;
  } catch (err) {
    console.error("[ControllerMapping] Failed to save mapping:", err);
    error.value = "Failed to save mapping";
  }
}

/**
 * Start polling for input during mapping.
 */
function startInputPolling() {
  function poll() {
    if (!mappingButton.value) return;

    // Check all gamepads for button presses
    const gps = navigator.getGamepads();
    for (const gp of gps) {
      if (!gp || !gp.connected) continue;

      const prevStates = prevButtonStates.value.get(gp.index) || [];

      for (let i = 0; i < gp.buttons.length; i++) {
        const pressed = gp.buttons[i].pressed;
        const wasPressed = prevStates[i] || false;

        if (pressed && !wasPressed) {
          assignInput(`gp:${i}`);
          return;
        }
      }

      prevButtonStates.value.set(gp.index, gp.buttons.map(b => b.pressed));
    }

    inputPollFrame = requestAnimationFrame(poll);
  }
  poll();
}

/**
 * Stop input polling.
 */
function stopInputPolling() {
  if (inputPollFrame !== null) {
    cancelAnimationFrame(inputPollFrame);
    inputPollFrame = null;
  }
}

/**
 * Handle keyboard key press during mapping.
 */
function onKeyDown(e: KeyboardEvent) {
  if (!mappingButton.value) return;

  // Ignore modifier keys alone and Escape (to allow canceling)
  if (["Shift", "Control", "Alt", "Meta", "Escape"].includes(e.key)) {
    if (e.key === "Escape") {
      cancelMapping();
    }
    return;
  }

  e.preventDefault();
  e.stopPropagation();

  // Use key code for consistent mapping across layouts
  assignInput(`kb:${e.code}`);
}

/**
 * Handle gamepad connected event.
 */
function onGamepadConnected() {
  updateGamepads();
}

/**
 * Handle gamepad disconnected event.
 */
function onGamepadDisconnected() {
  updateGamepads();
}

/**
 * Get button style based on controller element config.
 */
function getButtonStyle(element: GroupElement) {
  return {
    backgroundColor: element.color || '#666',
  };
}

/**
 * Get all buttons flattened from groups.
 */
function getAllButtons(): Array<{ name: string; element: GroupElement }> {
  if (!controllerProfile.value) return [];
  const buttons: Array<{ name: string; element: GroupElement }> = [];
  for (const group of Object.values(controllerProfile.value.groups)) {
    for (const [name, element] of Object.entries(group.elements)) {
      buttons.push({ name, element });
    }
  }
  return buttons;
}

// Watch for dialog open/close
watch(
  () => props.modelValue,
  (isOpen) => {
    if (isOpen) {
      loadData();
      startDetectionPolling();
    } else {
      cancelMapping();
      stopDetectionPolling();
    }
  }
);

onMounted(() => {
  window.addEventListener("gamepadconnected", onGamepadConnected);
  window.addEventListener("gamepaddisconnected", onGamepadDisconnected);
  updateGamepads();
});

onUnmounted(() => {
  window.removeEventListener("gamepadconnected", onGamepadConnected);
  window.removeEventListener("gamepaddisconnected", onGamepadDisconnected);
  stopInputPolling();
  stopDetectionPolling();
});
</script>

<template>
  <v-dialog
    v-model="dialogVisible"
    max-width="900"
    :attach="container"
    :content-class="needsRotation ? 'dialog-rotated' : ''"
  >
    <v-card>
      <v-card-title class="d-flex align-center pa-4">
        <v-icon class="mr-2">mdi-gamepad-variant</v-icon>
        Controller Mapping
        <v-chip v-if="controllerProfile" size="small" class="ml-2" color="primary">
          {{ controllerProfile.name }}
        </v-chip>
        <v-spacer />
        <v-btn icon="mdi-close" variant="text" size="small" @click="dialogVisible = false" />
      </v-card-title>

      <v-divider />

      <v-card-text class="pa-4">
        <!-- Loading state -->
        <div v-if="loading" class="text-center py-8">
          <v-progress-circular indeterminate color="primary" size="48" />
          <p class="mt-4">Loading controller profile...</p>
        </div>

        <!-- Error state -->
        <v-alert v-else-if="error" type="error" class="mb-4">
          {{ error }}
        </v-alert>

        <!-- Mapping interface -->
        <template v-else-if="controllerProfile">
          <!-- Gamepad detection status -->
          <v-alert
            :type="detectedGamepads.length > 0 ? 'success' : 'info'"
            density="compact"
            class="mb-4"
          >
            <div class="d-flex align-center flex-wrap ga-2">
              <template v-if="detectedGamepads.length > 0">
                <v-icon>mdi-gamepad-variant</v-icon>
                <span v-if="detectedGamepads.length === 1">
                  {{ gamepad?.id }}
                </span>
                <v-select
                  v-else
                  v-model="selectedGamepadIndex"
                  :items="detectedGamepads.map((g, i) => ({ title: g.id, value: i }))"
                  density="compact"
                  hide-details
                  variant="outlined"
                  style="max-width: 300px"
                />
              </template>
              <template v-else>
                <v-icon>mdi-gamepad-variant-outline</v-icon>
                <span>No gamepad detected. Press any button on your controller, or use keyboard.</span>
              </template>
            </div>
          </v-alert>

          <!-- Mapping in progress -->
          <v-alert
            v-if="mappingButton"
            type="warning"
            class="mb-4"
          >
            <div class="d-flex align-center">
              <v-progress-circular indeterminate size="20" class="mr-3" />
              <span>
                Press a <strong>gamepad button</strong> or <strong>keyboard key</strong> to map
                <strong>{{ mappingButton }}</strong>
                <span class="text-caption ml-2">(Escape to cancel)</span>
              </span>
              <v-spacer />
              <v-btn size="small" variant="text" @click="cancelMapping">
                Cancel
              </v-btn>
            </div>
          </v-alert>

          <v-row>
            <!-- Platform icon -->
            <v-col cols="12" md="4" class="d-flex align-center justify-center">
              <PlatformIcon
                :slug="platform"
                :name="controllerProfile.name"
                :size="180"
              />
            </v-col>

            <!-- Button mapping list -->
            <v-col cols="12" md="8">
              <v-list density="compact" class="button-list">
                <v-list-subheader>
                  {{ controllerProfile.name }} Buttons
                </v-list-subheader>

                <v-list-item
                  v-for="{ name, element } in getAllButtons()"
                  :key="name"
                  :class="{ 'mapping-active': mappingButton === name }"
                >
                  <template #prepend>
                    <div
                      class="button-indicator"
                      :style="getButtonStyle(element)"
                    >
                      {{ element.label }}
                    </div>
                  </template>

                  <v-list-item-title>{{ name }}</v-list-item-title>
                  <v-list-item-subtitle>
                    {{ getMappedButtonDisplay(name) }}
                  </v-list-item-subtitle>

                  <template #append>
                    <v-btn
                      size="x-small"
                      variant="text"
                      icon="mdi-close"
                      :disabled="!!mappingButton || !getInputForConsole(name)"
                      @click="clearMapping(name)"
                    />
                    <v-btn
                      size="small"
                      variant="tonal"
                      :disabled="!!mappingButton"
                      @click="startMapping(name)"
                    >
                      Map
                    </v-btn>
                  </template>
                </v-list-item>
              </v-list>
            </v-col>
          </v-row>
        </template>
      </v-card-text>

      <v-divider />

      <v-card-actions class="pa-4">
        <v-btn variant="text" @click="resetToDefaults" :disabled="!controllerProfile">
          Reset to Defaults
        </v-btn>
        <v-spacer />
        <v-btn variant="text" @click="dialogVisible = false">
          Cancel
        </v-btn>
        <v-btn color="primary" variant="flat" @click="saveMapping" :disabled="!controllerProfile">
          Save
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.button-list {
  max-height: 400px;
  overflow-y: auto;
}

.button-indicator {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: bold;
  color: white;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
  flex-shrink: 0;
}

.button-indicator.analog {
  background: #333;
  border: 2px solid #666;
}

.mapping-active {
  background: rgba(var(--v-theme-primary), 0.1);
}
</style>