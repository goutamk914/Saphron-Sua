import mongoose from 'mongoose';

const { Schema } = mongoose;

// Survey responses live in their own collection (an embedded array could hit the 16 MB
// document cap). Anonymous responses have no respondent; SurveyReceipt records THAT a
// user answered (one per survey+user, unique) without linking it to their answers.
const answerSchema = new Schema({ questionId: { type: Schema.Types.ObjectId, required: true }, value: { type: Schema.Types.Mixed } }, { _id: false });

const surveyResponseSchema = new Schema(
  {
    survey: { type: Schema.Types.ObjectId, ref: 'Survey', required: true, index: true },
    respondent: { type: Schema.Types.ObjectId, ref: 'User' },
    answers: { type: [answerSchema], default: [] },
    submittedAt: { type: Date, default: Date.now },
  },
  { versionKey: false }
);

const surveyReceiptSchema = new Schema(
  {
    survey: { type: Schema.Types.ObjectId, ref: 'Survey', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    at: { type: Date, default: Date.now },
  },
  { versionKey: false }
);
surveyReceiptSchema.index({ survey: 1, user: 1 }, { unique: true });

export const SurveyReceipt = mongoose.model('SurveyReceipt', surveyReceiptSchema);
export default mongoose.model('SurveyResponse', surveyResponseSchema);
