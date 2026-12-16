import { createApp } from 'vue';
import { createRouter, createWebHashHistory } from 'vue-router';
import App from './App.vue';
import LoginView from './views/LoginView.vue';
import PickerView from './views/PickerView.vue';

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/login' },
    { path: '/login', name: 'login', component: LoginView },
    { path: '/picker', name: 'picker', component: PickerView },
  ],
});

const app = createApp(App);
app.use(router);
app.mount('#app');
