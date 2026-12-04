import { Component, input } from '@angular/core';
import type { LabPanel } from '../../backend/src/services/types';

@Component({
  selector: 'app-lab-results',
  template: `
    @let result = panel();
    <h2>{{ result.code }}</h2>
    <p>Fecha del examen <time [attr.datetime]="result.date">{{ result.date }}</time></p>
    @for (group of result.groups; track group.name) {
      @let name = group.name === 'Hemograma' ? 'Hematología' : group.name;
      <h3>{{ name }}</h3>
      <div class="users-table">
        <table [attr.aria-label]="name">
          <thead><tr><th scope="col">Examen</th><th scope="col">Resultado</th><th scope="col">Unidad</th></tr></thead>
          <tbody>
            @for (row of group.rows; track row.exam) {
              <tr><th scope="row">{{ row.exam }}</th><td>{{ row.result }}</td><td>{{ row.unit || '—' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class LabResultsComponent {
  readonly panel = input.required<LabPanel>();
}
