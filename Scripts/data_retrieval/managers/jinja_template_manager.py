# File: template_manager.py

import json
import logging
import uuid
from datetime import datetime, timezone, timedelta
from jinja2.sandbox import SandboxedEnvironment
from data_retrieval.template_lookups import TemplateDefaults
from support.database_manager import DatabaseManager

#%%
class JinjaTemplateManager:
    """
    Manages the secure rendering of Jinja2 templates into usable context objects
    for retriever classes to use

    This class is solely responsible for housing the converting the configurations json
    in the configuration table into a usable structure;

    it does not execute any commands itself. All planning and infrastructure to execut the
    commands are handled by the retrievers
    """

    def __init__(self, db_manager: DatabaseManager=None):
        """
        Initializes a sandboxed Jinja2 environment with a set of safe, useful globals.
        By adding them here, any template can use them without needing them passed in the runtime_context.

        Args:
            db_manager (DatabaseManager): An instance of the DatabaseManager,
                which is required to fulfill the 'db_lookup' function within templates.
        """
        self.db = db_manager
        self.project_defaults=TemplateDefaults()
        self.jinja_env = SandboxedEnvironment()
        self._set_globals() #function to set any global functions we want

    def _set_globals(self):
        # --- Add globally accessible functions to the Jinja2 environment ---
        self.jinja_env.globals['now_utc'] = datetime.now(timezone.utc)
        self.jinja_env.globals['timedelta'] = timedelta #gets a time difference that can be added or subtracted from now
        self.jinja_env.globals['uuid'] = lambda: str(uuid.uuid4()) #gets a unique identifier
        self.jinja_env.globals['default_lookup'] = self.project_defaults._get_val #returns a requested attribute value
        # self.jinja_env.globals['db_lookup'] = self.db.execute_lookup #completes a lookup in the connected access database

        logging.info("TemplateManager initialized with sandboxed Jinja2 environment and global functions.")

    def render_config(self, template_string: str, context: dict = None) -> dict:
        '''


        Parameters
        ----------
        template_string : str
            The configuration template string fetched from the database.
        context : dict, optional
            A dictionary of runtime data (e.g., from command-line args)
            to be made available to the template.

            Example: in the template you might have get_info(company_id) as the function

            if context = {company_id : 100} then 100 automatically is put into the
            company_id field through a built in lookup
            The default is None.

        Returns
        -------
        dict
            The fully rendered configuration as a Python dictionary


        Raises:
            json.JSONDecodeError: If the rendered template string is not valid JSON.
            jinja2.exceptions.TemplateError: If there is a syntax error in the template itself.

        '''

        if context is None:
            context = {}

        try:
            # Compile the template from the provided string.
            template = self.jinja_env.from_string(template_string)

            # Render the template using both the global functions and the runtime context.
            rendered_string = template.render(context)

            # # Parse the resulting JSON string into a Python dictionary.
            # #make sure to clean up any single quotes with json appropriate double quotes
            # final_config = json.loads(rendered_json_string.replace("'", '"'))

            # logging.debug(f"Successfully rendered template into config object: {final_config}")
            return rendered_string

        except json.JSONDecodeError as e:
            logging.error(f"Template rendering failed: The output is not valid. Error: {e}")
            logging.error(f"Problematic rendering of {template_string}")
            # Re-raise the exception to signal a failure to the calling orchestrator.
            raise
        except Exception as e:
            logging.error(f"An unexpected error occurred during template rendering: {e}", exc_info=True)
            raise
