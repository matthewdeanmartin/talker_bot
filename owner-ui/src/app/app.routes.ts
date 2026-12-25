import { inject } from '@angular/core';
import type { CanActivateFn, Route, Routes } from '@angular/router';
import { Router } from '@angular/router';
import { SessionStore } from './core/session.store';
import { AgentPage } from './pages/agent';
import { BotPage } from './pages/bot';
import { CallbackPage } from './pages/callback';
import { LogPage } from './pages/log';
import { PeoplePage } from './pages/people';
import { QueuePage } from './pages/queue';
import { SignInPage } from './pages/sign-in';
import { VoicePage } from './pages/voice';

const signedIn: CanActivateFn = () =>
  inject(SessionStore).signedIn() ? true : inject(Router).parseUrl('/sign-in');
const page = (path: string, title: string, component: Route['component']): Route => ({
  path,
  title: title + ' · talker_bot',
  component,
  canActivate: [signedIn],
});

export const routes: Routes = [
  { path: 'sign-in', title: 'Sign in · talker_bot', component: SignInPage },
  { path: 'callback', title: 'Signing in · talker_bot', component: CallbackPage },
  page('queue', 'Queue', QueuePage),
  page('bot', 'Bot account', BotPage),
  page('voice', 'Voice', VoicePage),
  page('people', 'People', PeoplePage),
  page('agent', 'Agent', AgentPage),
  page('authorize', 'Authorize an agent', AgentPage),
  page('log', 'Log', LogPage),
  { path: '**', redirectTo: 'queue' },
];
