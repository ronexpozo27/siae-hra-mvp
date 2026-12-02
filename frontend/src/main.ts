import { Component } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';

@Component({
  selector: 'app-root',
  template: `
    <header>
      <h1>SIAE-HRA</h1>
      <p>Hospital Regional de Ayacucho · Servicio de Emergencia</p>
    </header>
    <main>
      <h2>Prototipo académico</h2>
    </main>
  `,
})
class AppComponent {}

bootstrapApplication(AppComponent).catch((error: unknown) => console.error(error));
