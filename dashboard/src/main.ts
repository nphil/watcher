/** Loading this module registers Watcher's custom Home Assistant panel and cards. */
import { defineElements, LuAppShell, LuButton, LuChip, LuGrid, LuImage, LuMediaRail, LuRoot, LuRow, LuSection, LuSegmented, LuSheet, LuState, LuViewStack } from "lucent-ha";
import { WatcherAudioPlayer } from "./audio-player.ts";
import "./components/watcher-cameras.ts";
import "./components/watcher-card-editors.ts";
import "./components/watcher-highlight-card.ts";
import "./components/watcher-species-list-card.ts";

// The toolkit's elements Watcher uses, registered as <watcher-lu-...>. Only these (and what they render) reach the bundle.
defineElements("watcher", [LuAppShell, WatcherAudioPlayer, LuButton, LuChip, LuGrid, LuImage, LuMediaRail, LuRoot, LuRow, LuSection, LuSegmented, LuSheet, LuState, LuViewStack]);
