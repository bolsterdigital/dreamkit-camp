// The events in the log of a task whose sentence only names who did it.
export const LOGZIN = {
  'taak.aangemaakt': 'logCreated',
  'taak.uitstel_overgenomen': 'logExtensionAccepted',
  'taak.reactie': 'logCommented',
  'taak.bijlage-opgeslagen': 'logImageAdded',
  'taak.klaar_gemeld': 'logReported',
  'taak.afgerond': 'logCompleted',
  'taak.heropend': 'logReopened',
  'tekst.achtergehouden_vervangen': 'logHiddenReplaced',
} as const;
