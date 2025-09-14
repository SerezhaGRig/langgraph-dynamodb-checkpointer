/**
 * LangGraph DynamoDB Checkpointer
 * 
 * A DynamoDB-based checkpoint saver implementation for LangGraph,
 * providing persistent state management for your LangGraph applications.
 */

export { DynamoDBSaver } from './dynamo';
export { getDynamoDBConfig, type DynamoDBConfig } from './config';

// Re-export useful types from LangGraph for convenience
export type {
  Checkpoint,
  CheckpointMetadata,
  CheckpointTuple,
} from '@langchain/langgraph';

export type { RunnableConfig } from '@langchain/core/runnables';

// Version
export const VERSION = '1.0.0';