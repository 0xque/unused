import logo from './assets/logo.svg';

export function App({ id }: { id: string }) {
  return <><img src={logo} /><img src={`/avatars/${id}.svg`} /></>;
}
