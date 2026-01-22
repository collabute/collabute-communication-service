import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InternalServiceClient,
  type InternalCallContext,
} from './internal-service-client';

export interface Task {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority: string;
  dueDate?: string;
  assignee?: {
    id: string;
    name: string;
    email?: string;
  };
  project?: {
    id: string;
    name: string;
  };
  url?: string;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  priority?: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  dueDate?: string;
  projectId?: string;
  assigneeId?: string;
}

export interface TaskSuggestion {
  id: string;
  title: string;
  description?: string;
  status: string;
  meetingId?: string;
  extractedText?: string;
}

export interface ProjectStats {
  projectName: string;
  total: number;
  completed: number;
  inProgress: number;
  todo: number;
}

/**
 * Client for Task Service internal APIs.
 * Provides access to tasks, suggestions, and project data.
 */
@Injectable()
export class TaskServiceClient {
  private readonly baseUrl: string;

  constructor(
    private readonly client: InternalServiceClient,
    private readonly configService: ConfigService,
  ) {
    this.baseUrl =
      this.configService.get<string>('TASK_SERVICE_URL') ??
      'http://localhost:3004';
  }

  /**
   * Get tasks assigned to the current user
   */
  async getMyTasks(
    ctx: InternalCallContext,
    options?: { includeCompleted?: boolean; limit?: number },
  ): Promise<{ type: string; tasks: Task[] }> {
    try {
      const response = await this.client.call<{ issues: Task[] }>(
        this.baseUrl,
        '/external-tasks/my-tasks',
        ctx,
        {
          query: {
            includeCompleted: String(options?.includeCompleted ?? false),
            limit: String(options?.limit ?? 10),
          },
        },
      );
      return { type: 'tasks', tasks: response.issues ?? [] };
    } catch (error) {
      return { type: 'tasks', tasks: [] };
    }
  }

  /**
   * Get overdue tasks
   */
  async getOverdueTasks(
    ctx: InternalCallContext,
    limit = 20,
  ): Promise<{ type: string; tasks: Task[] }> {
    try {
      const response = await this.client.call<{ issues: Task[] }>(
        this.baseUrl,
        '/external-tasks/overdue',
        ctx,
        {
          query: { limit: String(limit) },
        },
      );
      return { type: 'overdue_tasks', tasks: response.issues ?? [] };
    } catch (error) {
      return { type: 'overdue_tasks', tasks: [] };
    }
  }

  /**
   * Create a new task
   */
  async createTask(
    ctx: InternalCallContext,
    task: CreateTaskInput,
  ): Promise<{ type: string; task?: Task; error?: string }> {
    try {
      const created = await this.client.call<Task>(
        this.baseUrl,
        '/external-tasks',
        ctx,
        {
          method: 'POST',
          body: task,
        },
      );
      return { type: 'task_created', task: created };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown error';
      if (message.includes('not connected') || message.includes('401')) {
        return {
          type: 'task_created',
          error:
            'Linear is not connected. Please connect your Linear account in Settings.',
        };
      }
      return { type: 'task_created', error: 'Could not create task' };
    }
  }

  /**
   * Get AI-generated task suggestions from meetings
   */
  async getTaskSuggestions(
    ctx: InternalCallContext,
    meetingId?: string,
  ): Promise<{ type: string; suggestions: TaskSuggestion[] }> {
    try {
      const response = await this.client.call<{ suggestions: TaskSuggestion[] }>(
        this.baseUrl,
        '/suggestions',
        ctx,
        {
          query: {
            organizationId: ctx.organizationId,
            status: 'PENDING',
            ...(meetingId && { meetingId }),
          },
        },
      );
      return { type: 'task_suggestions', suggestions: response.suggestions ?? [] };
    } catch (error) {
      return { type: 'task_suggestions', suggestions: [] };
    }
  }

  /**
   * Get project statistics
   */
  async getProjectStats(
    ctx: InternalCallContext,
    projectName?: string,
  ): Promise<{ type: string; stats: ProjectStats | null; error?: string }> {
    try {
      const response = await this.client.call<ProjectStats>(
        this.baseUrl,
        '/external-tasks/stats',
        ctx,
        {
          query: projectName ? { projectName } : undefined,
        },
      );
      return { type: 'project_stats', stats: response };
    } catch (error) {
      return {
        type: 'project_stats',
        stats: null,
        error: 'Could not fetch project statistics',
      };
    }
  }

  /**
   * Get recent activity (updated tasks)
   */
  async getRecentActivity(
    ctx: InternalCallContext,
    limit = 10,
  ): Promise<{ type: string; tasks: Task[] }> {
    try {
      const response = await this.client.call<{ issues: Task[] }>(
        this.baseUrl,
        '/external-tasks/activity',
        ctx,
        {
          query: { limit: String(limit) },
        },
      );
      return { type: 'recent_activity', tasks: response.issues ?? [] };
    } catch (error) {
      return { type: 'recent_activity', tasks: [] };
    }
  }

  /**
   * Search tasks by query
   */
  async searchTasks(
    ctx: InternalCallContext,
    options: {
      query?: string;
      status?: string;
      priority?: string;
      limit?: number;
    },
  ): Promise<{ type: string; tasks: Task[] }> {
    try {
      const response = await this.client.call<{ issues: Task[] }>(
        this.baseUrl,
        '/external-tasks/search',
        ctx,
        {
          query: {
            ...(options.query && { q: options.query }),
            ...(options.status && { status: options.status }),
            ...(options.priority && { priority: options.priority }),
            limit: String(options.limit ?? 10),
          },
        },
      );
      return { type: 'tasks', tasks: response.issues ?? [] };
    } catch (error) {
      return { type: 'tasks', tasks: [] };
    }
  }
}
