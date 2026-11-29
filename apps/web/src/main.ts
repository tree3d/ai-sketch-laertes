import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import './style.css';
import { startPwa } from './pwa';
createApp(App).use(createPinia()).mount('#app');
startPwa();
