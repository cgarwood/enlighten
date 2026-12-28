import { createApp } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import { auth, currentUser, isAdmin, refreshAuth } from './lib/auth.ts';
import './style.css';

declare module 'vue-router' {
  interface RouteMeta {
    /** Who may open the page. Default: anyone signed in, person or panel. */
    access?: 'public' | 'signed-in' | 'admin';
    /** Full-screen page without the navigation bar. */
    bare?: boolean;
  }
}

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: () => import('./pages/DashboardsHomePage.vue') },
    {
      path: '/admin',
      component: () => import('./pages/AdminHomePage.vue'),
      meta: { access: 'admin' },
    },
    { path: '/classic', component: () => import('./pages/PanelPage.vue') },
    {
      path: '/d/:dashboard/:page?',
      component: () => import('./dashboard/DashboardPage.vue'),
      meta: { bare: true },
    },
    {
      path: '/overview/:room?',
      component: () => import('./pages/OverviewPage.vue'),
      meta: { bare: true },
    },
    {
      path: '/edit/:dashboard',
      component: () => import('./editor/EditorPage.vue'),
      meta: { access: 'admin', bare: true },
    },
    {
      path: '/admin/dashboards',
      component: () => import('./pages/AdminDashboardsPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/login',
      component: () => import('./pages/LoginPage.vue'),
      meta: { access: 'public', bare: true },
    },
    {
      path: '/setup',
      component: () => import('./pages/SetupPage.vue'),
      meta: { access: 'public', bare: true },
    },
    {
      path: '/pair',
      component: () => import('./pages/PairPage.vue'),
      meta: { access: 'public', bare: true },
    },
    {
      path: '/admin/automations',
      component: () => import('./pages/AdminAutomationsPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/automations/edit',
      component: () => import('./automation/AutomationEditPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/devices',
      component: () => import('./pages/AdminDevicesPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/rooms',
      component: () => import('./pages/AdminRoomsPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/rooms/:id',
      component: () => import('./pages/AdminRoomPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/entities',
      component: () => import('./pages/AdminEntitiesPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/variables',
      component: () => import('./pages/AdminVariablesPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/modules',
      component: () => import('./pages/AdminModulesPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/panels',
      component: () => import('./pages/AdminPanelsPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/panels/:id',
      component: () => import('./pages/AdminPanelPage.vue'),
      meta: { access: 'admin' },
    },
    {
      path: '/admin/users',
      component: () => import('./pages/AdminUsersPage.vue'),
      meta: { access: 'admin' },
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});

router.beforeEach(async (to) => {
  if (!auth.loaded) {
    try {
      await refreshAuth();
    } catch {
      // Server unreachable: carry on as signed out; the sign-in page shows the error.
    }
  }
  if (auth.setupRequired) return to.path === '/setup' || { path: '/setup', replace: true };
  // An admin who left the first-run setup halfway comes back to it from the start page.
  if (to.path === '/setup') return auth.setupStep ? true : '/';
  if (to.path === '/' && auth.setupStep) return { path: '/setup', replace: true };

  // An admin's start page is the state of the whole system.
  if (to.path === '/' && isAdmin.value) return { path: '/admin', replace: true };

  const access = to.meta.access ?? 'signed-in';
  if (access === 'public') {
    // A panel may still open /login, so a technician can sign in on it.
    if (to.path === '/login' && currentUser.value) return '/';
    if (to.path === '/pair' && auth.principal) return '/';
    return true;
  }
  if (!auth.principal) return { path: '/login', query: { next: to.fullPath }, replace: true };
  if (access === 'admin' && !isAdmin.value) return '/';
  return true;
});

createApp(App).use(router).mount('#app');
