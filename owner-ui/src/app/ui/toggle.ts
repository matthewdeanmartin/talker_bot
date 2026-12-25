import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/** A checkbox that shows the saved value, not the click, until the save works. */
@Component({
  selector: 'app-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="usa-checkbox">
      <input
        #box
        class="usa-checkbox__input"
        type="checkbox"
        [id]="key()"
        [checked]="on()"
        [attr.aria-describedby]="key() + '-help'"
        (change)="change(box)"
      />
      <label class="usa-checkbox__label" [for]="key()">{{ label() }}</label>
    </div>
    <p class="usa-hint" [id]="key() + '-help'">{{ help() }}</p>
  `,
})
export class Toggle {
  readonly key = input.required<string>();
  readonly label = input.required<string>();
  readonly help = input.required<string>();
  readonly on = input.required<boolean>();
  readonly flip = output<boolean>();
  protected change(box: { checked: boolean }): void {
    const wanted = box.checked;
    box.checked = this.on();
    this.flip.emit(wanted);
  }
}
