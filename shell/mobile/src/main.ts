import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import LoginView from './views/LoginView.vue';
import PickerView from './views/PickerView.vue';
import RuntimeView from './views/RuntimeView.vue';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/login' },
    { path: '/login', name: 'login', component: LoginView },
    { path: '/picker', name: 'picker', component: PickerView },
    { path: '/runtime', name: 'runtime', component: RuntimeView },
  ],
});

const app = createApp(App);
app.use(router);
app.mount('#app');
