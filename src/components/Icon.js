import { html } from '../lib/html.js';

const IC={home:'M3 11l9-8 9 8v10H3z',spark:'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',user:'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',file:'M6 3h9l4 4v14H6zM14 3v5h5',code:'M8 8l-5 4 5 4M16 8l5 4-5 4',send:'M22 2L11 13M22 2l-7 20-4-9-9-4z',job:'M3 8h18v12H3zM9 8V5h6v3',mail:'M3 5h18v14H3zM3 6l9 7 9-7',gear:'M12 9a3 3 0 100 6 3 3 0 000-6zM12 2v3M12 19v3M2 12h3M19 12h3',moon:'M21 13A9 9 0 1111 3a7 7 0 0010 10z',menu:'M3 6h18M3 12h18M3 18h18',trend:'M4 18l5-6 4 3 7-9',out:'M9 21H5V3h4M16 17l5-5-5-5M21 12H9',shield:'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',check:'M5 12l5 5 9-10',lock:'M5 11h14v10H5zM8 11V7a4 4 0 018 0v4',arrow:'M5 12h14M13 6l6 6-6 6'};
const Ic=({n})=>html`<svg class="i" viewBox="0 0 24 24"><path d=${IC[n]}/></svg>`;

export { IC, Ic };
