import { createPickerApp, type PickerUiAdapter } from './picker-app.js';
import type { GoogleRuntime } from './types.js';

interface GapiGlobal {
  load(apiName: string, options: { callback: () => void; onerror: () => void }): void;
}

interface PickerWindowGlobals {
  google?: GoogleRuntime;
  gapi?: GapiGlobal;
}

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const GAPI_SCRIPT_URL = 'https://apis.google.com/js/api.js';

function loadExternalScript(src: string): Promise<void> {
  const existing = document.querySelector(`script[src="${src}"]`);
  if (existing) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', () => reject(new Error(`Failed to load script: ${src}`)), {
      once: true,
    });
    document.head.appendChild(script);
  });
}

async function loadGisScript(): Promise<void> {
  const win = window as unknown as PickerWindowGlobals;
  if (win.google?.accounts?.oauth2) {
    return;
  }
  await loadExternalScript(GIS_SCRIPT_URL);
}

async function loadPickerApi(): Promise<void> {
  const win = window as unknown as PickerWindowGlobals;
  if (win.google?.picker) {
    return;
  }
  await loadExternalScript(GAPI_SCRIPT_URL);
  const gapi = win.gapi;
  if (!gapi) {
    throw new Error('Google API loader (gapi) did not initialize.');
  }
  await new Promise<void>((resolve, reject) => {
    gapi.load('picker', {
      callback: () => resolve(),
      onerror: () => reject(new Error('Failed to load Google Picker library.')),
    });
  });
}

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return el as T;
}

function bootstrap(): void {
  const titleEl = getRequiredElement<HTMLHeadingElement>('title');
  const subtitleEl = getRequiredElement<HTMLParagraphElement>('subtitle');
  const statusEl = getRequiredElement<HTMLParagraphElement>('status');
  const errorBannerEl = getRequiredElement<HTMLElement>('error-banner');
  const errorMessageEl = getRequiredElement<HTMLParagraphElement>('error-message');
  const retryBtn = getRequiredElement<HTMLButtonElement>('retry-btn');
  const errorCloseBtn = getRequiredElement<HTMLButtonElement>('error-close-btn');
  const doneBannerEl = getRequiredElement<HTMLElement>('done-banner');
  const doneCloseBtn = getRequiredElement<HTMLButtonElement>('done-close-btn');
  const launchBtn = getRequiredElement<HTMLButtonElement>('launch-btn');

  const ui: PickerUiAdapter = {
    setHeader(copy) {
      titleEl.textContent = copy.title;
      subtitleEl.textContent = copy.subtitle;
      launchBtn.textContent = copy.ctaLabel;
    },
    setLaunchEnabled(enabled) {
      launchBtn.disabled = !enabled;
    },
    setStatus(message) {
      statusEl.textContent = message;
    },
    showError(message, options) {
      errorMessageEl.textContent = message;
      retryBtn.hidden = !options.canRetry;
      errorBannerEl.hidden = false;
    },
    clearError() {
      errorMessageEl.textContent = '';
      retryBtn.hidden = true;
      errorBannerEl.hidden = true;
    },
    showDone() {
      doneBannerEl.hidden = false;
      launchBtn.hidden = true;
    },
  };

  const app = createPickerApp({
    locationSearch: window.location.search,
    fetchFn: window.fetch.bind(window),
    loadGisScript,
    loadPickerApi,
    getGoogleRuntime: () => (window as unknown as PickerWindowGlobals).google,
    closeWindow: () => window.close(),
    ui,
  });

  launchBtn.addEventListener('click', () => app.onLaunchClick());
  retryBtn.addEventListener('click', () => {
    void app.onRetryClick();
  });
  errorCloseBtn.addEventListener('click', () => app.onCloseClick());
  doneCloseBtn.addEventListener('click', () => app.onCloseClick());

  void app.init();
}

bootstrap();
