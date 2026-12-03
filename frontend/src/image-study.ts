import { Component, input } from '@angular/core';
import type { ImageReference } from '../../backend/src/services/types';

@Component({
  selector: 'app-image-study',
  template: `
    @let study = image();
    <figure>
      <img [src]="'/api/v1/services/img/assets/' + study.asset" [alt]="datasets[study.dataset]" width="128" height="128">
      <figcaption>
        {{ study.code }} · {{ datasets[study.dataset] }}.
        Imagen de referencia de <a href="https://doi.org/10.5281/zenodo.10519652" target="_blank" rel="noopener noreferrer">MedMNIST+</a>,
        <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>.
        No corresponde al DNI consultado.
      </figcaption>
    </figure>
  `,
})
export class ImageStudyComponent {
  readonly image = input.required<ImageReference>();
  readonly datasets = {
    organamnist: 'Tomografía abdominal axial de OrganAMNIST',
    breastmnist: 'Ecografía mamaria de BreastMNIST',
    pneumoniamnist: 'Radiografía de tórax de PneumoniaMNIST',
  } as const;
}
