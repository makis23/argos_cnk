// apps/server/src/modules/admin/moduleManager/service.ts
import pool from '../../../config/database';
import type { RowDataPacket } from 'mysql2/promise';
import { ModuleData } from '@argos/types';
import { removeModuleKeys, renameModuleKeys } from '../access/permissionStore';
import { log } from '../../../utils/log';

interface CreateModuleData {
  name: string;
  slug: string;
}

export class ModuleManagerService {
  async getModules(): Promise<ModuleData[]> {
    try {
      const [modules] = await pool.query(`
        SELECT 
          id,
          name,
          slug
        FROM module
        ORDER BY name ASC
      `);

      return modules as ModuleData[];
    } catch (error) {
      log.error('moduleManager', 'Database error in getModules:', error);
      throw error;
    }
  }

  async createModule(moduleData: CreateModuleData): Promise<ModuleData> {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      // Insert the new module
      const [result] = await connection.query(
        `INSERT INTO module (
          name,
          slug
        ) VALUES (?, ?)`,
        [
          moduleData.name,
          moduleData.slug
        ]
      );

      const moduleId = (result as any).insertId;

      // No permission rows are needed: holding no key for a module is having no access.

      await connection.commit();

      return {
        id: moduleId,
        ...moduleData
      };
    } catch (error) {
      await connection.rollback();
      log.error('moduleManager', 'Database error in createModule:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /** Rename a module. A slug change carries every permission key under the old slug with it. */
  async updateModule(id: number, moduleData: CreateModuleData, changedBy: number | null): Promise<void> {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      const [current] = await connection.query<RowDataPacket[]>('SELECT slug FROM module WHERE id = ? FOR UPDATE', [id]);

      await connection.query(
        `UPDATE module 
         SET name = ?,
             slug = ?
         WHERE id = ?`,
        [
          moduleData.name,
          moduleData.slug,
          id
        ]
      );

      if (current[0]) {
        await renameModuleKeys(connection, String(current[0].slug), moduleData.slug, changedBy);
      }

      await connection.commit();
    } catch (error) {
      await connection.rollback();
      log.error('moduleManager', 'Database error in updateModule:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  async deleteModule(id: number, deletedBy: number | null): Promise<void> {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      const [current] = await connection.query<RowDataPacket[]>('SELECT slug FROM module WHERE id = ? FOR UPDATE', [id]);

      // Revoke (and log) every key under the module before it disappears.
      if (current[0]) {
        await removeModuleKeys(connection, String(current[0].slug), deletedBy);
      }

      // The legacy table still has a foreign key to module.
      await connection.query('DELETE FROM module_user_rel WHERE module_id = ?', [id]);

      await connection.query('DELETE FROM module WHERE id = ?', [id]);

      await connection.commit();
    } catch (error) {
      await connection.rollback();
      log.error('moduleManager', 'Database error in deleteModule:', error);
      throw error;
    } finally {
      connection.release();
    }
  }
}

export const moduleManagerService = new ModuleManagerService();