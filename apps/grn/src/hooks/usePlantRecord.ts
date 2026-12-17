import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { v4 as uuidv4 } from 'uuid';
import {
  createJournalNote,
  getCropJournal,
  listHarvests,
  requestJournalPhotoUpload,
  updateMyCrop,
  uploadJournalPhoto,
} from '../services/api';
import type { GrowerCropItem } from '../types/listing';
import { cropUpdatePayload } from '../services/cropUpdatePayload';
import { createLogger } from '../utils/logging';

const logger = createLogger('plant-record');

export interface PlantObservationInput {
  occurredOn: string;
  title: string;
  body?: string;
  photo?: File | null;
}

export function usePlantRecord(crop: GrowerCropItem) {
  const client = useQueryClient();
  // One key per draft, so a retried save never creates a second observation.
  const observationKey = useRef(uuidv4());
  const uploadedPhotoKey = useRef<string | null>(null);
  const harvests = useQuery({
    queryKey: ['harvests', crop.id],
    queryFn: () => listHarvests(crop.id),
  });
  const history = useQuery({
    queryKey: ['cropJournal', crop.id],
    queryFn: () => getCropJournal(crop.id),
  });
  const notes = useMutation({
    mutationKey: ['crop-record', crop.id],
    mutationFn: (text: string) => {
      const current = client.getQueryData<GrowerCropItem[]>(['myCrops'])?.find((item) => item.id === crop.id) ?? crop;
      return updateMyCrop(crop.id, { ...cropUpdatePayload(current, current.bedId), notes: text.trim() });
    },
    onSuccess: (updated) => {
      client.setQueryData<GrowerCropItem[]>(['myCrops'], (items) => items?.map((item) => item.id === updated.id ? updated : item));
      void client.invalidateQueries({ queryKey: ['myCrops'] });
      logger.info('Plant notes saved', { cropId: crop.id });
    },
    onError: (error) => logger.error('Plant notes could not be saved', error instanceof Error ? error : undefined),
  });
  const observation = useMutation({
    mutationKey: ['crop-observation', crop.id],
    mutationFn: async ({ photo, ...input }: PlantObservationInput) => {
      let photoKey: string | undefined;
      if (photo) {
        if (!uploadedPhotoKey.current) {
          const intent = await requestJournalPhotoUpload(photo);
          await uploadJournalPhoto(intent, photo);
          uploadedPhotoKey.current = intent.photoKey;
        }
        photoKey = uploadedPhotoKey.current;
      }
      return createJournalNote({ ...input, photoKey, growerCropId: crop.id }, observationKey.current);
    },
    onSuccess: () => {
      observationKey.current = uuidv4();
      uploadedPhotoKey.current = null;
      void client.invalidateQueries({ queryKey: ['cropJournal', crop.id] });
      void client.invalidateQueries({ queryKey: ['gardenJournal'] });
      logger.info('Plant observation saved', { cropId: crop.id });
    },
    onError: (error) => logger.error('Plant observation could not be saved', error instanceof Error ? error : undefined),
  });
  /** Call when the draft changes so an edited draft is saved as new content. */
  const startNewObservation = () => {
    observationKey.current = uuidv4();
    // A lost response may leave the old note owning its photo. Deleting
    // that note must never delete the new observation's photo.
    uploadedPhotoKey.current = null;
  };
  return { harvests, history, notes, observation, startNewObservation };
}
