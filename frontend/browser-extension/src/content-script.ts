import {
  EXTENSION_CHANNEL,
  PAGE_CHANNEL,
  extensionReadyEvent,
  isTrustedPlaySayOrigin,
} from "./protocol";
import { routePageMessage } from "./content-bridge";

if (isTrustedPlaySayOrigin(window.location.origin)) {
  const extensionVersion = chrome.runtime.getManifest().version;
  const post = (extensionEvent: unknown) => window.postMessage(
    { channel: EXTENSION_CHANNEL, event: extensionEvent },
    window.location.origin,
  );

  window.addEventListener("message", (event) => {
    routePageMessage(
      { data: event.data, origin: event.origin, source: event.source },
      { channel: PAGE_CHANNEL, origin: window.location.origin, window },
      { extensionVersion, post, send: (message) => chrome.runtime.sendMessage(message) },
    );
  });

  chrome.runtime.onMessage.addListener((message) => {
    post(message);
  });

  post(extensionReadyEvent(extensionVersion));
}
