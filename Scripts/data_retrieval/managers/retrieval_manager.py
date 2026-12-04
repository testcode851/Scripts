# -*- coding: utf-8 -*-
"""
Created on Thu Jun 25 13:51:01 2026

@author: u64746
"""
#!!! ToDo: should i have this manager send the entire config to the retriever as a single variable
#       and let the retriever parse out the kwargs or do i parse the kwargs here
#       and pass the trimmed down dict to the retriever??

import logging
from typing import Dict, Any, List
from datetime import datetime
from data_retrieval.support_functions import unpack_dataset
import inspect
import re
import json
import ast
# Import the custom classes from their respective files
from support.database_manager import DatabaseManager
from .jinja_template_manager import JinjaTemplateManager
from data_retrieval.retrievers.retriever_registry import retriever_registry
from copy import copy

#%%
def dot_notationalize_dict(dictionary:dict, parent_name:str, separator:str)->dict:
    '''
    takes a dictionary and converts al the keys from key_name to parent_name(separator)key_name
    '''
    formatted_dict={}

    for key, item in dictionary.items():
       formatted_dict[f'{parent_name}{separator}{key}']=item

    return formatted_dict

#%%
class RetrievalManager():
    """
    This class is the heavy lifter for fetching data
    It handles the general workflow of getting:
    1. the configuration strings from the db
    2. formatting them using the format method or a JinjaTemplateManager instance
    3. looking up the correct retriever in the register
    4. call the retriever's fetch_data method
    5. writing the data to the database


    """
    ######################################################################
    #if we ever need to change the field names in the table, these can be updated
    # here instead of parsing through the whole script

    # --- Table names in the database ---
    CONFIG_TABLE_NAME= "retriever_configs"
    RETRIEVER_METHODS_TABLE='retriever_methods'
    MANUFACTURERS_TABLE_NAME="Manufacturers"
    API_INFO_TABLE_NAME="API_endpoints"

    # --- field names in the retriever config table ----
    API_FK_FIELD='api_key'
    OUTPUT_TABLE_FIELD = 'output_table_name'
    CONFIG_TEMPLATE_FIELD = 'config'
    RETRIEVER_METHOD_FK_FIELD='retriever_id' #this is in the config table

    # --- field names in the retriever methods table ---
    RETRIEVER_METHOD_NAME_FIELD='method_name' #this is in the retriever methods table
    RETRIEVER_NAME_FIELD="retriever_name"
    ######################################################################

    JINJA_SEPARATOR='_'


    def __init__(self, db_manager: DatabaseManager, template_manager: JinjaTemplateManager):
        """Initializes the data fetcher with necessary manager dependencies.
        #1. set up the database connection and manager
        #2. set up the jinja template manager
        #3. read in the retriever registry
        #4. initialize retriever instance cache
        """

        self.db = db_manager
        self.template_mgr = template_manager
        self.registry_cache={}


        logging.info("Data Retrieval Manager initialized.")

    def run_request(self, company_pk : int, data_config_pk : int, runtime_context :dict = None):
        """
        The main execution method.
        #1. look up api config information in the db
        #2. pull company, api, and any other info needed from the db
        #3. combine all info we've looked up into a single dict
        #4. configure any remaining arguments with the jinja2 template iterativly until done
        #5. look up the retriever in the database and cache, creating a retriever instance if necessary
        #6. send the final fetch data command
        #7. write the returned data to the database

        Parameters
        ----------
        company_pk : int
            the primary key of the company we want to fetch data on
            uses the MANUFACTURERS_TABLE_NAME for lookup
        data_config_pk:
            the primary key of the data we want to fetch for the specified company
            corresponds to a single entry in the config table
            uses the CONFIG_TABLE_NAME for lookup
        runtime_context (Dict[str, Any], optional):
            External data passed in from a higher-level script (e.g., from command-line arguments).
            This context is used to enrich the Jinja2 rendering to convert configs
            into usable data for the data retrieval

        """
        logging.info(f"Starting retrieval for company {company_pk} on config {data_config_pk}")
        if runtime_context is None:
            runtime_context = {}

        runtime_context['company_pk']=company_pk
        runtime_context['data_config_pk']=data_config_pk
        runtime_context['runtime']=str(datetime.now())

        ###################################
        #set up some key attributes
        #want these rewritten every time this is run
        self.company_pk=company_pk
        ###################################
        #actually run the process

        try:
            logging.info(f"--- Processing CONFIGURATION: {data_config_pk} ---")

            # --- 1. fetch the data configuration information from the table ---
            data_config_info = self.db.execute_lookup(
                            table_name=self.CONFIG_TABLE_NAME,
                            row_id=data_config_pk,
                            field_name=None #return the whole row
                            )
            #pull out the data we need
            raw_config_string=re.sub('\s', '', data_config_info[self.CONFIG_TEMPLATE_FIELD]) # strip any whitespace characters
            retriever_method_id=data_config_info[self.RETRIEVER_METHOD_FK_FIELD]
            api_id=data_config_info[self.API_FK_FIELD]
            output_table=data_config_info[self.OUTPUT_TABLE_FIELD]

            # ---2. pull company, api and any other info needed to format the config ---
            company_info =self.db.execute_lookup(
                            table_name=self.MANUFACTURERS_TABLE_NAME,
                            row_id=company_pk,
                            field_name=None #return the whole row
                            )
            # company_info=dot_notationalize_dict(dictionary=company_info, parent_name=self.MANUFACTURERS_TABLE_NAME, separator=self.JINJA_SEPARATOR)

            if api_id:
                api_info =self.db.execute_lookup(
                                table_name=self.API_INFO_TABLE_NAME,
                                row_id=api_id,
                                field_name=None #return the whole row
                                )
                # api_info=dot_notationalize_dict(dictionary=api_info, parent_name=self.API_INFO_TABLE_NAME, separator=self.JINJA_SEPARATOR)
            else:
                api_info={}


            # --- 3. combine all info we've looked up into a single dict ---
            # config_context= runtime_context | company_info | api_info
            config_context={'context':runtime_context,
                            self.API_INFO_TABLE_NAME:api_info,
                            self.MANUFACTURERS_TABLE_NAME:company_info
                            }

            # --- 4. configure any remaining arguments with the jinja2 template ---
            formatted_config=copy(raw_config_string)
            last_formatted_config=''

            #there may be nested {{ XXX }} items among the data, so iterate until done
            while last_formatted_config != formatted_config:
                last_formatted_config=formatted_config
                formatted_config = self.template_mgr.render_config(formatted_config,
                                                                  context=config_context)

            #convert to json or dict:
            try:
                formatted_config=formatted_config.replace("'",'"') #make sure no issues w/ json. remove later
                config_dict=json.loads(formatted_config)
            except Exception as e:
                logging.warning(f'Failure converting config using json.loads. check configs string. {e}')
                logging.info(f'attempting to load config using ast literal eval')
                try:
                    config_dict=ast.literal_eval(formatted_config)
                    if type(config_dict) is not dict:
                        raise
                except:
                    logging.warning(f'Failure converting config using ast literal eval. check configs string. {e}')\


            # --- 5. look up the retriever in the database and cache, creating a retriever instance if necessary ---
            retriever_info = self.db.execute_lookup(
                            table_name=self.RETRIEVER_METHODS_TABLE,
                            row_id=retriever_method_id,
                            field_name=None #return the whole row
                            )
            retriever_name=retriever_info[self.RETRIEVER_NAME_FIELD]
            method_name=retriever_info[self.RETRIEVER_METHOD_NAME_FIELD]

            #get the retriever from cache
            retriever = self.registry_cache.get(retriever_name)
            if not retriever:
                retriever=retriever_registry._registry.get(retriever_name)()
                self.registry_cache[retriever_name]=retriever

            # --- 6. send the final fetch data command ---
            raw_data=retriever.fetch_data(method=method_name, config=config_dict)
            clean_records=self._normalize_response(raw_data)

            # --- 7. write the returned data to the database ---

            if not output_table:
                raise ValueError(f"'target_table' is not defined in the rendered config ID {data_config_pk}")

            if retriever_name == "sec_edgar_retriever" and method_name == "get_company_facts":
                if len(clean_records) != 1:
                    raise ValueError("SEC retrieval must return one company summary.")
                metadata = {key: runtime_context[key]
                            for key in ("company_pk", "data_config_pk", "runtime")}
                record = {**metadata, **clean_records[0]}
                for name in (output_table, *record):
                    self.db._validate_identifier(name)
                connection = self.db.get_connection()
                cursor = connection.cursor()
                try:
                    cursor.execute(
                        f"SELECT [company_pk] FROM [{output_table}] WHERE [company_pk] = ?",
                        company_pk,
                    )
                    if cursor.fetchone() is None:
                        columns = ", ".join(f"[{field}]" for field in record)
                        placeholders = ", ".join("?" for _ in record)
                        cursor.execute(f"INSERT INTO [{output_table}] ({columns}) VALUES ({placeholders})",
                                       tuple(record.values()))
                    else:
                        fields = [field for field in record if field != "company_pk"]
                        assignments = ", ".join(f"[{field}] = ?" for field in fields)
                        cursor.execute(f"UPDATE [{output_table}] SET {assignments} WHERE [company_pk] = ?",
                                       tuple(record[field] for field in fields) + (company_pk,))
                    connection.commit()
                    logging.info("Saved 1 SEC company summary in %s for company_pk=%s.", output_table, company_pk)
                except Exception:
                    connection.rollback()
                    raise
                finally:
                    cursor.close()
            elif (retriever_name, method_name) in {
                ("google_news_retriever", "get_news"),
                ("company_website_retriever", "find_websites"),
            }:
                if clean_records:
                    metadata = {key: runtime_context[key]
                                for key in ("company_pk", "data_config_pk", "runtime")}
                    records = [{**metadata, **record} for record in clean_records]
                    connection = self.db.get_connection()
                    try:
                        self.db.insert_rows(table_name=output_table, data=records)
                    except Exception:
                        connection.rollback()
                        raise
                else:
                    logging.info("%s returned no records for company_pk=%s.", retriever_name, company_pk)
            else:
                self.db.write_data(output_table, clean_records, metadata=runtime_context)

        except Exception as e:
            logging.error(f"Failed pipeline step for configuration {data_config_pk}. Error: {e}", exc_info=True)

        logging.info("Pipeline run has finished.")



    def _normalize_response(self, raw_data: Any) -> List[Dict[str, Any]]:
        """
        Ensures the API response is a list of dictionaries, suitable for database insertion.
        This provides a basic transformation layer. For more complex JSON, this method may need enhancement.

        Args:
            raw_data (Any): The raw JSON response from _make_request.

        Returns:
            List[Dict[str, Any]]: A list of dictionaries.
        """
        cleaned_data=unpack_dataset(raw_data)
        if isinstance(cleaned_data, dict):
            # If the API returns a single JSON object, wrap it in a list.
            return [cleaned_data]
        elif isinstance(cleaned_data, list):
            # If it's already a list, ensure all elements are dicts (a light check).
            if all(isinstance(item, dict) for item in cleaned_data):
                return cleaned_data
            else:
                 raise TypeError("API response is a list but contains non-dictionary items.")
        else:
            raise TypeError(f"API response must be a JSON object or array, but got type {type(raw_data)}.")
