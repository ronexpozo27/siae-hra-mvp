import { UiIcon } from './ui-icon';
import { Component, input } from '@angular/core';
import type { ImageReference } from '../../backend/src/services/types';

const medmnist = { label: 'MedMNIST+', url: 'https://doi.org/10.5281/zenodo.10519652' };

@Component({
  selector: 'app-image-study',
  imports: [UiIcon],
  template: `
    @let study = image();
    @let reference = datasets[study.dataset];
    @let url = '/api/v1/services/img/assets/' + study.asset;
    <figure>
      <img [src]="url" [alt]="reference.modality" width="128" height="128">
      <div class="users-actions"><button type="button" class="secondary" (click)="viewer.showModal()"><app-icon name="expand" /> Ver imagen</button></div>
      <figcaption>
        {{ study.code }} · {{ reference.modality }}.<br>
        Región anatómica: {{ reference.region }}.
        @if (date()) { Fecha simulada: <time [attr.datetime]="date()">{{ date() }}</time>. }<br>
        Imagen de referencia de <a [href]="reference.source.url" target="_blank" rel="noopener noreferrer">{{ reference.source.label }}</a>,
        <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>.
        No corresponde al DNI consultado.
      </figcaption>
    </figure>
    <dialog #viewer [attr.aria-label]="reference.modality">
      <img [src]="url" [alt]="reference.modality">
      <p>Referencia académica sin validez clínica. Ajena al paciente consultado.</p>
      <button type="button" class="secondary" (click)="viewer.close()"><app-icon name="close" /> Cerrar imagen</button>
    </dialog>
  `,
  styles: `
    figure { margin-inline: 0; }
    figure img { object-fit: contain; }
    dialog { max-width: 92vw; max-height: 94vh; border: 1px solid #cbd5e1; border-radius: 12px; padding: 20px; }
    dialog::backdrop { background: #16344999; }
    dialog img { display: block; width: min(80vw, 640px); max-height: 68vh; object-fit: contain; }
  `,
})
export class ImageStudyComponent {
  readonly image = input.required<ImageReference>();
  readonly date = input('');
  readonly datasets = {
    organamnist: { modality: 'Tomografía axial (TAC)', region: 'Abdomen', source: medmnist },
    breastmnist: { modality: 'Ecografía', region: 'Mama', source: medmnist },
    pneumoniamnist: { modality: 'Radiografía', region: 'Tórax', source: medmnist },
    'figshare-brain-mri': { modality: 'Resonancia magnética', region: 'Cerebro',
      source: { label: 'Jun Cheng · Figshare', url: 'https://doi.org/10.6084/m9.figshare.1512427.v8' } },
  };
}
