import "../assets/css/listing-loading.css";
import { t } from "./i18n";

export function renderListingLoading(): string {
  return `<div class="listing-loading" role="status">
    <svg class="listing-loading-art" viewBox="0 0 240 180" width="240" height="180" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="116" cy="157" rx="59" ry="5" fill="var(--sage, #e8ecdf)"/>
      <g class="listing-loading-ground" fill="none" stroke="var(--line, #d9ddd0)" stroke-width="2" stroke-linecap="round">
        <path d="M38 157h20m15 0h8m18 0h25m20 0h12m19 0h25"/>
      </g>
      <g class="listing-loading-dust" fill="var(--orange, #ba481e)">
        <circle cx="58" cy="149" r="2"/><circle cx="43" cy="153" r="1.5"/><circle cx="65" cy="140" r="1"/>
      </g>
      <g class="listing-loading-bird">
        <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="5">
          <g class="listing-loading-leg listing-loading-leg-back" stroke="#ae7859">
            <path d="M117 108l-14 23 19 21m0 0 10 1m-10-1 2-6"/>
          </g>
          <g class="listing-loading-leg listing-loading-leg-front" stroke="var(--orange, #ba481e)">
            <path d="M117 108l14 23-22 21m0 0 12 1m-12-1 2-6"/>
          </g>
        </g>
        <path d="M89 87Q68 65 64 79l15 19-16-2q3 15 26 12" fill="var(--forest, #163e32)"/>
        <path d="M135 91c15-6 10-28 15-43q3-10 15-10" fill="none" stroke="#cda080" stroke-width="10" stroke-linecap="round"/>
        <ellipse cx="111" cy="96" rx="35" ry="24" fill="var(--forest, #163e32)"/>
        <path d="M87 90q16-10 35 1l9 8q-21 17-44-9" fill="#e8ecdf"/>
        <path d="M93 93q12 4 25 3m-17 4 14 1" fill="none" stroke="#c2cbb7" stroke-width="2" stroke-linecap="round"/>
        <path d="m172 34 16 6-16 5" fill="var(--orange, #ba481e)"/>
        <ellipse cx="165" cy="38" rx="12" ry="9" fill="#cda080"/>
        <circle cx="169" cy="35" r="2" fill="var(--forest, #163e32)"/>
        <circle cx="169.5" cy="34.5" r=".6" fill="#fffdf7"/>
      </g>
    </svg>
    <p data-i18n="Loading property from the relay. Please wait.">${t("Loading property from the relay. Please wait.")}</p>
  </div>`;
}
