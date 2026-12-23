export type TransferAction = 'copy' | 'move';

export type TransferKind = 'copy' | 'decrypt' | 'download' | 'encrypt' | 'move' | 'upload';

export interface TransferState {
  kind: TransferKind;
  label: string;
  progress: number;
}
