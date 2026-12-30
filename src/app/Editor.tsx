import App from '../App';
import { session } from './session';

export default function Editor() {
  return <App store={session.store} />;
}
