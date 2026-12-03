import { Component, input } from '@angular/core';
import type { ClinicalHistory } from '../../backend/src/services/types';

@Component({
  selector: 'app-clinical-history',
  template: `
    @let history = profile();
    <h2>Historial clínico sintético</h2>
    <p class="notice">Datos completamente sintéticos. Sin validez clínica.</p>
    @if (history.summary; as summary) {
      <dl class="users-fields">
        <div><dt>Código sintético</dt><dd>{{ summary.code }}</dd></div>
        <div><dt>Grupo sanguíneo y factor Rh</dt><dd>{{ summary.bloodGroup }}{{ summary.rh }}</dd></div>
        <div><dt>Alergias</dt><dd>{{ summary.allergies.join(', ') || 'Ninguna registrada' }}</dd></div>
        <div><dt>Revisiones anteriores</dt><dd>{{ summary.reviewCount }}</dd></div>
      </dl>
      <h3>Antecedentes</h3>
      <p>{{ summary.background }}</p>
      <h3>Últimas medicaciones simuladas</h3>
      @if (summary.medications.length) {
        <ul>
          @for (item of summary.medications; track $index) { <li>{{ item.date }} · {{ item.name }}</li> }
        </ul>
      } @else { <p>Ninguna registrada</p> }
    }
    <h3>Últimas revisiones</h3>
    <div class="users-table">
      <table>
        <thead><tr><th>Fecha</th><th>Motivo</th></tr></thead>
        <tbody>
          @for (review of history.attentions; track $index) {
            <tr><td>{{ review.date }}</td><td>{{ review.type }}</td></tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
export class ClinicalHistoryComponent {
  readonly profile = input.required<ClinicalHistory>();
}
