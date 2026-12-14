const categorization = require('./ai/categorization');
const anomalyDetection = require('./ai/anomaly_detection');
const financialInsights = require('./ai/financial_insights');
const forecasting = require('./ai/forecasting');
const aiAssistant = require('./ai/ai_assistant');
const aiProvider = require('./ai/ai_provider');
const receiptScanner = require('./ai/receipt_scanner');

/**
 * Backward-compatible classification wrapper used across legacy endpoints/tests.
 */
function classifyTransaction(description, options = {}) {
  return categorization.classifyTransactionHybrid(description, options);
}

module.exports = {
  // Module 1: Auto Categorization
  classifyTransaction,
  classifyTransactionHybrid: categorization.classifyTransactionHybrid,
  recordClassificationFeedback: categorization.recordFeedback,
  evaluateClassificationModel: categorization.evaluateClassificationModel,

  // Module 2: Anomaly Detection
  runAnomalyDetection: anomalyDetection.runAnomalyDetection,
  listAnomalyAlerts: anomalyDetection.listAnomalyAlerts,
  updateAnomalyAlertStatus: anomalyDetection.updateAnomalyAlertStatus,
  evaluateAnomalyDetector: anomalyDetection.evaluateAnomalyDetector,

  // Module 3: Financial Habits & Summary
  computeFinancialInsightsData: financialInsights.computeFinancialInsightsData,
  getFinancialInsightsReport: financialInsights.getFinancialInsightsReport,

  // Module 4: Forecasting
  buildFinancialForecast: forecasting.buildFinancialForecast,
  evaluateForecastModels: forecasting.evaluateForecastModels,

  // Module 5: AI Financial Assistant
  askFinancialAssistant: aiAssistant.askFinancialAssistant,
  listConversations: aiAssistant.listConversations,
  createConversation: aiAssistant.createConversation,
  getConversationHistory: aiAssistant.getConversationHistory,
  clearConversationHistory: aiAssistant.clearConversationHistory,

  // Module 6: Multimodal Receipt Scanner
  scanReceiptImage: receiptScanner.scanReceiptImage,

  // Provider Status
  getAiProviderStatus: aiProvider.getProviderStatus
};
