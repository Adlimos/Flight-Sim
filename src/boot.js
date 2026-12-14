// Runs first, before the main bundle (Cesium and the sim, several megabytes) has arrived: it puts
// up the loading screen and its scene straight away. main.js takes the loader over from here.
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles.css';
import { Loader } from './app/loader.js';

const loader = new Loader(document.querySelector('#loading'));
loader.begin({ solid: true, scene: 'approach', steps: ['Globe', 'Airports', 'Hangar'] });
loader.step(0, 'Loading the globe');
window.__boot = { loader };
// the rest of the app, fetched while the scene plays
import('./main.js');
