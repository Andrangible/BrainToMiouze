import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { captureErrors, logEvent } from './debug/store'

// Debug log (settings → Débogage): errors of the page, and each start of the app with its version.
captureErrors()
void logEvent('app', { ...__APP_BUILD__, url: location.href.split('?')[0], userAgent: navigator.userAgent })

const app = mount(App, { target: document.getElementById('app')! })

// Offline use and installation (PWA). Not in development: the dev server's files change all the time.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
}

export default app
